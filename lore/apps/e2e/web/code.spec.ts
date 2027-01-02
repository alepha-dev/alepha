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
  saveRank,
  setCapability,
} from "./_helpers.ts";

/**
 * The code browser (#E167, #Q4140), on a self-hosted Lore: a repository
 * created and pushed to with git, then read in the browser, from the tree to
 * a blame line leading to its quest. And a member on a rank without
 * `code:read`, for whom every code page does not exist.
 */

/**
 * `git` in a working copy with a fixed identity, never a prompt and no
 * global config. `more` is read at each call, for a commit's dates.
 */
const gitIn =
  (dir: string, home: string, more: Record<string, string> = {}) =>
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
        ...more,
      },
    }).trim();

const write = (dir: string, path: string, content: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
};

/**
 * A project with Build's repositories on, its repository named like it, and
 * an API key to push with.
 */
const aRepository = async (page: Page, title: string) => {
  const project = await createProjectViaWizard(page, title);
  await setCapability(page, project.id, "build", {
    enabled: true,
  });
  // Enabling Build seeds the project's repository (`slug === project.slug`, #Q5629).
  const repoRes = await page.request.get(
    (await apiPath(page, "getGitRepository")).replace(
      ":projectId",
      String(project.id),
    ),
  );
  expect(repoRes.ok(), await repoRes.text()).toBe(true);
  const { repository: repo } = (await repoRes.json()) as {
    repository: { id: number; slug: string };
  };
  expect(repo.slug).toBe(project.slug);
  const connected = await page.request.post(
    (await apiPath(page, "connectCodeRepository")).replace(
      ":projectId",
      String(project.id),
    ),
    { data: { provider: "lore", repositoryId: repo.id } },
  );
  expect(connected.ok(), await connected.text()).toBe(true);
  const key = await page.request.post(await apiPath(page, "createApiKey"), {
    data: { name: "git" },
  });
  expect(key.ok(), await key.text()).toBe(true);
  const token = ((await key.json()) as { token: string }).token;
  return { ...project, token };
};

const invite = async (
  page: Page,
  slug: string,
  email: string,
  rank: RegExp,
) => {
  await page.goto(`/${slug}/settings/members`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^invite$/i }).click();
  await page.getByPlaceholder("user@example.com").fill(email);
  await page.getByTestId("invite-rank").click();
  await page.getByRole("option", { name: rank }).click();
  const sent = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /send invitation/i }).click();
  expect((await sent).ok()).toBe(true);
};

test.describe("Code browser", () => {
  test("from a push to a blame line leading to its quest", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(150_000);
    const t = Date.now();
    await registerAndVerify(page, `code${t}@example.com`, "CodePass123!");
    const project = await aRepository(page, `Code${t}`.slice(0, 20));
    const quest = await apiPost<{ shortId: number }>(page, "createQuest", {
      projectId: project.id,
      title: "Greet the reader",
      description: "seeded",
      area: "Main",
      priority: "medium",
      objectives: [],
    });

    // A small history: a README, a commit naming the quest, a branch with
    // a slash in its name.
    const home = mkdtempSync(join(tmpdir(), "lore-e2e-code-"));
    try {
      const work = join(home, "work");
      mkdirSync(work);
      const git = gitIn(work, home);
      git("init", "--quiet", "-b", "main");
      write(work, "README.md", "# Hello\n\nSee [the guide](docs/guide.md).\n");
      write(work, "docs/guide.md", "# Guide\n");
      write(work, "src/hello.ts", "export const hello = 1;\n");
      // Every package from a registry of its own: the check asks npm nothing.
      write(work, ".npmrc", "registry=https://npm.acme.example/\n");
      write(
        work,
        "package.json",
        JSON.stringify({ dependencies: { "acme-kit": "^1.0.0" } }),
      );
      write(
        work,
        "package-lock.json",
        JSON.stringify({
          lockfileVersion: 3,
          packages: { "": {}, "node_modules/acme-kit": { version: "1.2.0" } },
        }),
      );
      git("add", "-A");
      git("commit", "--quiet", "-m", "first");
      const remote = new URL(`${baseURL}/${project.slug}.git`);
      remote.username = "x";
      remote.password = project.token;
      // The branch's creation first: a commit lands on a quest when it
      // reaches a branch that already existed.
      git("push", "--quiet", remote.toString(), "main");
      write(
        work,
        "src/hello.ts",
        "export const hello = 1;\nexport const world = 2;\n",
      );
      git(
        "commit",
        "--quiet",
        "-am",
        `feat: greet the world #Q${quest.shortId}`,
      );
      git("checkout", "--quiet", "-b", "feat/x");
      write(work, "src/side.ts", "export const side = true;\n");
      git("add", "-A");
      git("commit", "--quiet", "-m", "side work");
      git("checkout", "--quiet", "main");
      git("push", "--quiet", remote.toString(), "main", "feat/x");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }

    await test.step("the Code entry opens the repository, its tree and README", async () => {
      await page.goto(`/${project.slug}`);
      await page
        .getByRole("link", { name: /^code$/i })
        .first()
        .click();
      await expect(page).toHaveURL(new RegExp(`/${project.slug}/code$`));
      await expect(page.getByTestId("code-readme")).toContainText("Hello", {
        timeout: 15_000,
      });
      await expect(
        page.getByTestId("code-tree").getByRole("link", { name: "src" }),
      ).toBeVisible();
    });

    await test.step("the branch menu, on Files, Commits and Compare", async () => {
      const pick = async (at: string, name: string, to: string) => {
        await page.goto(`/${project.slug}/code/${at}`);
        await page.getByTestId("code-revision-menu").first().click();
        await page.getByRole("menuitem", { name }).click();
        await expect(page).toHaveURL(
          new RegExp(`/${project.slug}/code/${to}$`),
        );
      };
      await pick("tree/main", "feat/x", "tree/feat/x");
      await pick("commits/main", "feat/x", "commits/feat/x");
      await pick("compare/main...main", "feat/x", "compare/feat/x...main");
    });

    await test.step("a file, highlighted and numbered, and its history", async () => {
      await page.goto(`/${project.slug}/code/blob/main/src/hello.ts`);
      await expect(page.getByTestId("code-lines")).toContainText("world", {
        timeout: 15_000,
      });
      await expect(page.getByTestId("code-file-details")).toContainText(
        "greet the world",
        { timeout: 15_000 },
      );
      await page.goto(`/${project.slug}/code/commits/main/src/hello.ts`);
      await expect(page.getByTestId("code-commits")).toContainText(
        "greet the world",
        { timeout: 15_000 },
      );
    });

    await test.step("a commit, its diff and its quest", async () => {
      await page
        .getByRole("link", { name: /greet the world/ })
        .first()
        .click();
      await expect(page.getByTestId("code-commit")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("code-diff-file").first()).toContainText(
        "export const world = 2;",
      );
      await expect(
        page
          .getByTestId("code-commit")
          .getByRole("link", {
            name: new RegExp(`#Q${quest.shortId}\\b`),
          })
          .first(),
      ).toHaveAttribute("href", `/${project.slug}/quests/${quest.shortId}`);
    });

    await test.step("two branches compared, one named with a slash", async () => {
      await page.goto(`/${project.slug}/code/compare/main...feat/x`);
      await expect(page.getByTestId("code-compare-counts")).toContainText("1", {
        timeout: 15_000,
      });
      await expect(page.getByTestId("code-compare")).toContainText("side work");
    });

    await test.step("the dependencies, checked after the push", async () => {
      await page
        .getByTestId("code-repo-tabs")
        .getByRole("link", { name: "Dependencies" })
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/${project.slug}/code/dependencies$`),
      );
      const row = page
        .getByTestId("code-dependencies")
        .getByRole("row", { name: /acme-kit/ });
      await expect(row).toContainText("Other registry", { timeout: 20_000 });
      await row.getByText("acme-kit").click();
      await expect(
        page
          .getByTestId("code-dependency-panel")
          .getByRole("link", { name: "package.json" }),
      ).toHaveAttribute("href", `/${project.slug}/code/blob/main/package.json`);
    });

    await test.step("a blame line, its quest and the quest's page", async () => {
      await page.goto(`/${project.slug}/code/blame/main/src/hello.ts`);
      // The old address opens the file with its blame.
      await expect(page).toHaveURL(
        /\/code\/blob\/main\/src\/hello\.ts\?blame=true/,
      );
      const line = page.locator('[data-line="2"]');
      await expect(line).toContainText("greet the world", { timeout: 20_000 });
      await line.getByRole("link", { name: /^Line 2:/ }).hover();
      await expect(page.getByTestId("code-line-card")).toContainText(
        `#Q${quest.shortId}`,
      );
      await line.getByRole("link", { name: /^Line 2:/ }).click();
      await page
        .getByTestId("code-commit")
        .getByRole("link", { name: new RegExp(`#Q${quest.shortId}\\b`) })
        .first()
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/${project.slug}/quests/${quest.shortId}`),
      );
    });

    await test.step("the quest's commit links back into the repository", async () => {
      const link = page
        .locator(`a[href*="/${project.slug}/code/commit/"]`)
        .first();
      await expect(link).toBeVisible({ timeout: 15_000 });
      await expect(link).not.toHaveAttribute("target", "_blank");
    });
  });

  /**
   * Thirteen tags drew thirteen short entries that all read at once, then grew
   * and pushed each other down, under a "not released" that arrived last
   * (#Q6707).
   */
  test("the Tags page keeps its place while it loads", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(150_000);
    const t = Date.now();
    await registerAndVerify(page, `tags${t}@example.com`, "CodePass123!");
    const project = await aRepository(page, `Tags${t}`.slice(0, 20));
    const home = mkdtempSync(join(tmpdir(), "lore-e2e-tags-"));
    try {
      const work = join(home, "work");
      mkdirSync(work);
      const dates: Record<string, string> = {};
      const git = gitIn(work, home, dates);
      const remote = new URL(`${baseURL}/${project.slug}.git`);
      remote.username = "x";
      remote.password = project.token;
      // A minute apart: the page orders tags by the date of their commit.
      let clock = 1_790_000_000;
      const commit = (subject: string) => {
        clock += 60;
        dates.GIT_AUTHOR_DATE = `${clock} +0000`;
        dates.GIT_COMMITTER_DATE = `${clock} +0000`;
        git("commit", "--quiet", "--allow-empty", "-m", subject);
      };
      git("init", "--quiet", "-b", "main");
      for (let tag = 1; tag <= 13; tag++) {
        for (let part = 1; part <= 5; part++) {
          commit(`feat: part ${part} of version ${tag}`);
        }
        git("tag", `1.${tag}.0`);
      }
      for (let part = 1; part <= 5; part++) commit(`fix: later ${part}`);
      git("push", "--quiet", remote.toString(), "main", "--tags");

      await page.context().addInitScript(() => {
        const state = window as unknown as { shift: number };
        state.shift = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            state.shift += (entry as unknown as { value: number }).value;
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      /**
       * Opens the page in a tab of `width`, and answers how often it asked
       * for `code/compare` and `code/since-tag`.
       */
      const open = async (width: number, height: number, newest: string) => {
        const tab = await page.context().newPage();
        await tab.setViewportSize({ width, height });
        const asked: string[] = [];
        tab.on("request", (request) => {
          asked.push(`${request.url()} ${request.postData() ?? ""}`);
        });
        await tab.goto(`/${project.slug}/code/tags`);
        const entries = tab.getByTestId("code-tag");
        await expect(entries).toHaveCount(14, { timeout: 20_000 });
        // The push is answered before its commits are indexed, and the page
        // may be open by then: it reads them again, with no reload (#Q6833).
        await expect(entries.first()).toContainText(newest, {
          timeout: 60_000,
        });
        // The window `ui.repeated-action` counts in.
        await tab.waitForTimeout(2_000);
        const shift = await tab.evaluate(
          () => (window as unknown as { shift: number }).shift,
        );
        expect(shift, `${width} px`).toBeLessThan(0.1);
        const all = asked.join(" ");
        return {
          tab,
          compared: all.match(/code\/compare\?/g)?.length ?? 0,
          since: all.match(/code\/since-tag/g)?.length ?? 0,
        };
      };
      const everySize = async (newest: string) =>
        Promise.all(
          (
            [
              [1728, 903],
              [1440, 900],
              [1280, 720],
              [375, 667],
            ] as const
          ).map(([width, height]) => open(width, height, newest)),
        );
      const opened = await everySize("later 5");
      for (const { compared } of opened) {
        expect(compared).toBeLessThanOrEqual(6);
      }

      // Scrolled a little at a time, every tag has its commits before it
      // shows: no line of its placeholder is ever on the screen.
      const { tab } = opened[1]!;
      await tab.bringToFront();
      await tab.getByTestId("code-tags").hover();
      const placeholders = async (margin: number) =>
        tab
          .getByTestId("code-tag-loading")
          .evaluateAll(
            (nodes, below) =>
              nodes.filter(
                (it) =>
                  it.getBoundingClientRect().top < window.innerHeight + below,
              ).length,
            margin,
          );
      // The page reads a tag from 400 px under the screen. Each step waits for
      // the tags the next one could show, however slow the answer (#Q6921):
      // a page that reads a tag only once it shows never gets there.
      const step = 150;
      const ahead = async (margin: number) =>
        expect
          .poll(async () => placeholders(margin), { timeout: 60_000 })
          .toBe(0);
      const position = async () =>
        tab.getByTestId("code-tags").evaluate((it) => ({
          top: it.scrollTop,
          end: it.scrollTop + it.clientHeight >= it.scrollHeight - 1,
        }));
      await ahead(400);
      for (let turn = 0; turn < 30; turn++) {
        const before = await position();
        await tab.mouse.wheel(0, step);
        await expect
          .poll(async () => {
            const { top, end } = await position();
            return end || top >= before.top + step - 1;
          })
          .toBe(true);
        expect(await placeholders(0)).toBe(0);
        await ahead(step * 2);
      }
      await expect(
        tab.getByText("part 1 of version 1", { exact: true }),
      ).toBeVisible({ timeout: 15_000 });

      // The newest tag on the last commit: nothing over it, nothing moves.
      git("tag", "1.14.0");
      git("push", "--quiet", remote.toString(), "--tags");
      await Promise.all(opened.map((it) => it.tab.close()));
      for (const { since } of await everySize("1.14.0")) {
        expect(since).toBe(0);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a member on a rank without code:read meets no code page", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(150_000);
    const t = Date.now();
    await registerAndVerify(page, `codeowner${t}@example.com`, "CodePass123!");
    const project = await aRepository(page, `NoCode${t}`.slice(0, 20));
    // A custom rank that is Viewer without any code permission (a Viewer
    // seeded with Build on holds code:read).
    const ranks = (await (
      await page.request.get(
        (await apiPath(page, "getOrganizationRanks")).replace(
          ":organizationId",
          project.organizationId,
        ),
      )
    ).json()) as { items: Array<{ key: string; permissions: string[] }> };
    const viewer = ranks.items.find((it) => it.key === "viewer");
    await saveRank(
      page,
      project.organizationId,
      "no-code",
      "No code",
      viewer!.permissions.filter((it) => !it.startsWith("code:")),
    );
    const reader = await newUserContext(browser, baseURL!, "nocode");
    try {
      await invite(page, project.slug, reader.email, /^no code$/i);
      await openAccount(reader.page, "invitations");
      const accepted = reader.page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          /\/api\/invitations\/[^/]+\/accept$/.test(r.url()),
        { timeout: 15_000 },
      );
      await reader.page.getByRole("button", { name: /^accept$/i }).click();
      expect((await accepted).ok()).toBe(true);

      // The project itself opens; its code does not exist.
      await reader.page.goto(`/${project.slug}/activity`);
      await reader.page.waitForLoadState("networkidle");
      await expect(reader.page.getByText(/something went wrong/i)).toHaveCount(
        0,
      );
      for (const path of [
        `/${project.slug}/code`,
        `/${project.slug}/code/commits/main`,
        `/${project.slug}/code/branches`,
        `/${project.slug}/code/dependencies`,
      ]) {
        await reader.page.goto(path);
        await reader.page.waitForLoadState("networkidle");
        await expect(
          reader.page.getByText(/page not found/i),
          path,
        ).toBeVisible({ timeout: 10_000 });
      }
    } finally {
      await reader.ctx.close();
    }
  });
});
