import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  apiPost,
  createProjectViaWizard,
  newUserContext,
  openAccount,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * End-to-end Lore PR web workflow (#Q5446, #E225): HTTP push over Lore Git,
 * UI New PR sheet, inline diff comment + reply + resolve, second-member
 * approve (respecting self-review refusal), fast-forward and squash merges,
 * and quest `landing -> completed` + `quests.commits` commit trail sync.
 */

const gitIn =
  (dir: string, home: string) =>
  (...args: string[]) =>
    execFileSync("git", ["-c", "credential.helper=", ...args], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_AUTHOR_NAME: "Ada Lore",
        GIT_AUTHOR_EMAIL: "ada@example.com",
        GIT_COMMITTER_NAME: "Ada Lore",
        GIT_COMMITTER_EMAIL: "ada@example.com",
      },
    }).trim();

const write = (dir: string, path: string, content: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
};

const seedProjectAndRepo = async (page: Page, title: string) => {
  const project = await createProjectViaWizard(page, title);
  await setCapability(page, project.id, "build", { enabled: true });
  const created = await page.request.post(
    (await apiPath(page, "createGitRepository")).replace(
      ":projectId",
      String(project.id),
    ),
    { data: { slug: "api" } },
  );
  expect(created.ok(), await created.text()).toBe(true);
  const repo = (await created.json()) as { id: number };
  const connected = await page.request.post(
    (await apiPath(page, "connectCodeRepository")).replace(
      ":projectId",
      String(project.id),
    ),
    { data: { provider: "lore", repositoryId: repo.id } },
  );
  expect(connected.ok(), await connected.text()).toBe(true);
  const key = await page.request.post(await apiPath(page, "createApiKey"), {
    data: { name: "pr-e2e-git" },
  });
  expect(key.ok(), await key.text()).toBe(true);
  const token = ((await key.json()) as { token: string }).token;
  return { ...project, token };
};

const inviteMember = async (page: Page, slug: string, email: string) => {
  await page.goto(`/${slug}/settings/members`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^invite$/i }).click();
  await page.getByPlaceholder("user@example.com").fill(email);
  await page.getByTestId("invite-rank").click();
  await page.getByRole("option", { name: /^member$/i }).click();
  const sent = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /send invitation/i }).click();
  expect((await sent).ok()).toBe(true);
};

const getQuest = async (page: Page, questId: number) => {
  const url = (await apiPath(page, "getQuestById")).replace(
    ":id",
    String(questId),
  );
  const res = await page.request.get(url);
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as {
    id: number;
    shortId: number;
    metadata: { status: string };
    commits?: Array<{ sha: string; message?: string }>;
  };
};

test.describe("Lore Pull Requests", () => {
  test("push, open PR via UI, inline comment/reply/resolve, second-member approve, FF & Squash merge, and quest trail", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20_000);
    const t = Date.now();
    await registerAndVerify(page, `prowner${t}@example.com`, "PrPass123!");
    const project = await seedProjectAndRepo(page, `PrE2e${t}`.slice(0, 20));

    // Invite a second member so approval respects self-review refusal.
    const reviewer = await newUserContext(browser, baseURL!, "prreviewer");
    try {
      await inviteMember(page, project.slug, reviewer.email);
      await openAccount(reviewer.page, "invitations");
      const acceptedInvite = reviewer.page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          /\/api\/invitations\/[^/]+\/accept$/.test(r.url()),
        { timeout: 15_000 },
      );
      await reviewer.page.getByRole("button", { name: /^accept$/i }).click();
      expect((await acceptedInvite).ok()).toBe(true);

      // Create two quests and accept both so completing them while a PR is open
      // moves them into `landing` before merge transitions them to `completed`.
      const q1 = await apiPost<{ id: number; shortId: number }>(
        page,
        "createQuest",
        {
          projectId: project.id,
          title: "Fast-forward PR quest",
          description: "Seeded for FF merge",
          area: "Main",
          priority: "medium",
          objectives: [],
        },
      );
      const q2 = await apiPost<{ id: number; shortId: number }>(
        page,
        "createQuest",
        {
          projectId: project.id,
          title: "Squash PR quest",
          description: "Seeded for Squash merge",
          area: "Main",
          priority: "medium",
          objectives: [],
        },
      );
      for (const q of [q1, q2]) {
        const readyUrl = (await apiPath(page, "readyQuest")).replace(
          ":id",
          String(q.id),
        );
        const acceptUrl = (await apiPath(page, "acceptQuest")).replace(
          ":id",
          String(q.id),
        );
        await page.request.post(readyUrl, { data: {} });
        const acc = await page.request.post(acceptUrl, { data: {} });
        expect(acc.ok(), await acc.text()).toBe(true);
      }

      // Push main, feat/ff (naming #Q1), and feat/squash (naming #Q2).
      const home = mkdtempSync(join(tmpdir(), "lore-e2e-pr-"));
      let ffSha = "";
      try {
        const work = join(home, "work");
        mkdirSync(work);
        const git = gitIn(work, home);
        git("init", "--quiet", "-b", "main");
        write(work, "src/app.ts", "export const app = 1;\n");
        git("add", "-A");
        git("commit", "--quiet", "-m", "chore: init");
        const remote = new URL(`${baseURL}/${project.slug}/api.git`);
        remote.username = "x";
        remote.password = project.token;
        git("push", "--quiet", remote.toString(), "main");

        git("checkout", "--quiet", "-b", "feat/ff");
        write(
          work,
          "src/app.ts",
          "export const app = 1;\nexport const featureOne = true;\n",
        );
        git(
          "commit",
          "--quiet",
          "-am",
          `feat: add feature one #Q${q1.shortId}`,
        );
        ffSha = git("rev-parse", "HEAD");
        git("push", "--quiet", remote.toString(), "feat/ff");

        git("checkout", "--quiet", "main");
        git("checkout", "--quiet", "-b", "feat/squash");
        write(work, "src/two.ts", "export const featureTwo = 2;\n");
        git("add", "-A");
        git("commit", "--quiet", "-m", `feat: add feature two #Q${q2.shortId}`);
        git("push", "--quiet", remote.toString(), "feat/squash");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }

      await test.step("open PR #1 via UI New PR sheet", async () => {
        await page.goto(`/${project.slug}/code/api/pulls`);
        await page.getByTestId("pr-list-new").click();
        await expect(page.getByTestId("pr-create-sheet")).toBeVisible({
          timeout: 15_000,
        });

        await page.getByTestId("pr-create-head").click();
        await page
          .getByRole("option", { name: "feat/ff", exact: true })
          .click();
        await page
          .getByTestId("pr-create-title")
          .fill(`feat: add feature one (#Q${q1.shortId})`);
        await page
          .getByTestId("pr-create-body")
          .fill("Implements feature one.");
        await page.getByTestId("pr-create-submit").click();

        await expect(page).toHaveURL(
          new RegExp(`/${project.slug}/code/api/pulls/1$`),
          { timeout: 15_000 },
        );
        await expect(page.getByTestId("pr-detail-title")).toContainText(
          `feat: add feature one (#Q${q1.shortId})`,
        );
      });

      // Complete q1 while PR #1 is open so it enters `landing`.
      const completeQ1 = await page.request.post(
        (await apiPath(page, "completeQuest")).replace(":id", String(q1.id)),
        { data: { message: "Ready to land via PR #1" } },
      );
      expect(completeQ1.ok(), await completeQ1.text()).toBe(true);
      expect((await getQuest(page, q1.id)).metadata.status).toBe("landing");

      await test.step("post inline diff comment, reply, and resolve", async () => {
        await page.getByText("Files changed", { exact: true }).click();
        await expect(page.getByTestId("pr-files-tab")).toBeVisible({
          timeout: 15_000,
        });

        const addBtn = page.getByTestId("diff-add-comment-src/app.ts:new:2");
        await addBtn.click({ force: true });
        await page
          .getByTestId("pr-inline-composer-input")
          .fill("Check naming here.");
        await page.getByTestId("pr-inline-composer-submit").click();
        await expect(page.getByTestId("pr-inline-thread")).toContainText(
          "Check naming here.",
          { timeout: 15_000 },
        );

        await page.getByTestId("pr-inline-reply-open").click();
        await page
          .getByTestId("pr-inline-reply-input")
          .fill("Looks great to me.");
        await page.getByTestId("pr-inline-reply-submit").click();
        await expect(page.getByTestId("pr-inline-reply")).toContainText(
          "Looks great to me.",
          { timeout: 15_000 },
        );

        await page.getByTestId("pr-thread-resolve").click();
        await expect(page.getByTestId("pr-comment-resolved")).toBeVisible({
          timeout: 15_000,
        });
      });

      await test.step("second member approves PR #1", async () => {
        await reviewer.page.goto(`/${project.slug}/code/api/pulls/1`);
        await expect(
          reviewer.page.getByTestId("pr-review-approve"),
        ).toBeEnabled({ timeout: 15_000 });
        await reviewer.page
          .getByTestId("pr-review-body")
          .fill("LGTM from reviewer");
        await reviewer.page.getByTestId("pr-review-approve").click();
        await expect(
          reviewer.page.getByTestId("pr-review-badge"),
        ).toContainText("Approved", { timeout: 15_000 });
      });

      await test.step("fast-forward merge PR #1 completes #Q1 with commit trail", async () => {
        await page.reload();
        await expect(page.getByTestId("pr-review-badge")).toContainText(
          "Approved",
          { timeout: 15_000 },
        );
        await page.getByTestId("pr-action-merge").click();
        await expect(page.getByTestId("pr-merge-dialog")).toBeVisible();
        await page.getByTestId("pr-merge-submit").click();
        await page.getByRole("button", { name: /^confirm merge$/i }).click();
        await expect(page.getByTestId("pr-state-badge")).toContainText(
          "Merged",
          { timeout: 15_000 },
        );

        const afterQ1 = await getQuest(page, q1.id);
        expect(afterQ1.metadata.status).toBe("completed");
        expect(
          (afterQ1.commits ?? []).some((c) =>
            c.sha.startsWith(ffSha.slice(0, 7)),
          ),
        ).toBe(true);
      });

      await test.step("squash merge PR #2 completes #Q2 with squash commit trail", async () => {
        await page.goto(`/${project.slug}/code/api/pulls`);
        await page.getByTestId("pr-list-new").click();
        await page.getByTestId("pr-create-head").click();
        await page
          .getByRole("option", { name: "feat/squash", exact: true })
          .click();
        await page
          .getByTestId("pr-create-title")
          .fill(`feat: add feature two (#Q${q2.shortId})`);
        await page.getByTestId("pr-create-submit").click();
        await expect(page).toHaveURL(
          new RegExp(`/${project.slug}/code/api/pulls/2$`),
          { timeout: 15_000 },
        );

        const completeQ2 = await page.request.post(
          (await apiPath(page, "completeQuest")).replace(":id", String(q2.id)),
          { data: { message: "Ready to squash land via PR #2" } },
        );
        expect(completeQ2.ok(), await completeQ2.text()).toBe(true);
        expect((await getQuest(page, q2.id)).metadata.status).toBe("landing");

        await page.getByTestId("pr-action-merge").click();
        await expect(page.getByTestId("pr-merge-dialog")).toBeVisible();
        await page.getByTestId("pr-merge-submit").click();
        await page.getByRole("button", { name: /^confirm merge$/i }).click();
        await expect(page.getByTestId("pr-state-badge")).toContainText(
          "Merged",
          { timeout: 15_000 },
        );

        const afterQ2 = await getQuest(page, q2.id);
        expect(afterQ2.metadata.status).toBe("completed");
        expect((afterQ2.commits ?? []).length).toBeGreaterThanOrEqual(1);
      });
    } finally {
      await reviewer.ctx.close();
    }
  });
});
