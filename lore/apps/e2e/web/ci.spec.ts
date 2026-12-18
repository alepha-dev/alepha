import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * End-to-end Lore CI web workflow (#Q5510, #Q5634, #E231):
 * - Create & edit a DB-defined CI pipeline from Settings > Pipelines
 * - Trigger a manual dispatch and inspect the run detail page & rerun action
 * - Follow an in-app PR commit status check link directly to the CI run/job view
 * - Manage encrypted CI secrets and default CI machine in Settings > Pipelines > Options (and legacy /settings/ci redirect)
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

async function seedRepoWithBranches(page: Page, title: string) {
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

  const tokenRes = await page.request.post(
    await apiPath(page, "createApiKey"),
    {
      data: { name: "ci-web-e2e-git" },
    },
  );
  expect(tokenRes.ok(), await tokenRes.text()).toBe(true);
  const { token } = (await tokenRes.json()) as { token: string };

  const work = mkdtempSync(join(tmpdir(), "lore-ci-web-e2e-"));
  const home = join(work, ".home");
  mkdirSync(home, { recursive: true });
  const git = gitIn(work, home);
  const remoteUrl = new URL(
    `${new URL(page.url()).origin}/${project.slug}/api.git`,
  );
  remoteUrl.username = "x";
  remoteUrl.password = token;
  const remote = remoteUrl.toString();

  git("init", "-b", "main");
  write(work, "README.md", "# CI Web E2E\n");
  git("add", "-A");
  git("commit", "-m", "initial commit");
  git("remote", "add", "origin", remote);
  git("push", "-u", "origin", "main");

  git("checkout", "-b", "feat/ci-web");
  write(work, "src/index.ts", "export const ok = true;\n");
  git("add", "-A");
  git("commit", "-m", "feat: add index");
  const headSha = git("rev-parse", "HEAD");
  git("push", "-u", "origin", "feat/ci-web");

  rmSync(work, { recursive: true, force: true });
  return { project, headSha };
}

test.describe("Lore CI web UI (#Q5510)", () => {
  test("creates pipeline, dispatches run, follows PR check link in-app, and manages CI settings", async ({
    page,
  }) => {
    const t = Date.now();
    await registerAndVerify(page, `ciowner${t}@example.com`, "CiPass123!");
    const { project } = await seedRepoWithBranches(page, "CI Web Project");

    // 1. Open Settings > Pipelines and create a pipeline.
    await page.goto(`/${project.slug}/settings/pipelines`);
    await expect(
      page.getByRole("heading", { name: "Pipelines" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "New pipeline" }).click();
    await expect(page.getByText("New CI pipeline")).toBeVisible();
    await page.getByRole("button", { name: "Create pipeline" }).click();
    await expect(
      page.getByText("Verify", { exact: true }).first(),
    ).toBeVisible();

    // 2. Dispatch the pipeline manually -> lands on run detail page.
    await page.getByRole("button", { name: "Run" }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    await page.waitForURL(`**/${project.slug}/settings/pipelines/runs/api/**`);
    await expect(page.getByText("#1 Verify")).toBeVisible();

    // 3. Trigger Rerun -> creates run #2.
    await page.getByRole("button", { name: "Rerun", exact: true }).click();
    await expect(page.getByText("#2 Verify")).toBeVisible();

    // 4. Open a PR on feat/ci-web -> PR commit status links directly to CI run in-app.
    const prRes = await page.request.post(
      (await apiPath(page, "createCodePullRequest"))
        .replace(":projectId", String(project.id))
        .replace(":slug", "api"),
      {
        data: {
          title: "Feature PR with CI",
          headRef: "feat/ci-web",
          baseRef: "main",
        },
      },
    );
    expect(prRes.ok(), await prRes.text()).toBe(true);
    const pr = (await prRes.json()) as { number: number };

    await page.goto(`/${project.slug}/code/api/pulls/${pr.number}`);
    const checkLink = page.locator(
      `a[href^="/${project.slug}/settings/pipelines/runs/api/"]`,
    );
    await expect(checkLink.first()).toBeVisible();
    await expect(checkLink.first()).not.toHaveAttribute("target", "_blank");
    await checkLink.first().click();
    await page.waitForURL(`**/${project.slug}/settings/pipelines/runs/api/**`);

    // 5. Settings > Pipelines > Options (via legacy /settings/ci redirect): default machine picker & encrypted secrets card.
    await page.goto(`/${project.slug}/settings/ci`);
    await page.waitForURL(`**/${project.slug}/settings/pipelines/options`);
    await expect(page.getByText("Default CI machine")).toBeVisible();
    await expect(page.getByText("CI secrets", { exact: true })).toBeVisible();
  });
});
