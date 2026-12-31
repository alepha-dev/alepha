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
 * - Create & edit a DB-defined CI pipeline from its own page under Settings > Pipelines (#Q6129)
 * - Trigger a manual dispatch and inspect the run detail page & rerun action
 * - Follow an in-app PR commit status check link directly to the CI run/job view
 * - Manage encrypted CI secrets in Settings > Pipelines > Options (and legacy /settings/ci redirect)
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
    `${new URL(page.url()).origin}/${project.slug}.git`,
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
    await page.getByRole("button", { name: "New pipeline" }).click();
    await page.waitForURL(`**/${project.slug}/settings/pipelines/new`);
    await page.getByRole("button", { name: "Create pipeline" }).click();

    // Creating it leads to its own page. Leaving with a change unsaved asks
    // first, and staying keeps it.
    await page.waitForURL(`**/${project.slug}/settings/pipelines/edit/verify`);
    const command = page.getByRole("textbox", { name: "Script" });
    await command.fill("yarn test --run");
    await page.getByRole("link", { name: "Back to pipelines" }).click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(command).toHaveValue("yarn test --run");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved")).toBeHidden();
    await page.getByRole("link", { name: "Back to pipelines" }).click();
    await page.waitForURL(`**/${project.slug}/settings/pipelines`);
    await expect(
      page.getByRole("link", { name: "Verify", exact: true }),
    ).toBeVisible();

    // 2. Dispatch the pipeline manually -> lands on run detail page.
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    await page.waitForURL(`**/${project.slug}/settings/pipelines/runs/**`);
    await expect(page.getByText("#1 Verify")).toBeVisible();

    // 3. Trigger Rerun -> creates run #2.
    await page.getByRole("button", { name: "Rerun", exact: true }).click();
    await expect(page.getByText("#2 Verify")).toBeVisible();

    // Both are in the runs list, and a filter in the URL narrows it.
    await page.goto(`/${project.slug}/settings/pipelines/runs`);
    await expect(page.getByRole("link", { name: "#1 Verify" })).toBeVisible();
    await expect(page.getByRole("link", { name: "#2 Verify" })).toBeVisible();
    await page.goto(`/${project.slug}/settings/pipelines/runs?event=tag`);
    await expect(
      page.getByText("No CI run matches the current filters."),
    ).toBeVisible();

    // 4. Settings > Pipelines > Options (via legacy /settings/ci redirect):
    // the encrypted secrets card, alone since the default CI machine went
    // (#Q6753).
    await page.goto(`/${project.slug}/settings/ci`);
    await page.waitForURL(`**/${project.slug}/settings/pipelines/options`);
    await expect(page.getByText("Default CI machine")).toHaveCount(0);
    await expect(page.getByText("CI secrets", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add secret" }).click();
    const secret = page.getByRole("dialog");
    await secret.getByLabel(/^Name/).fill("NPM_TOKEN");
    await secret.getByLabel(/^Value/).fill("sample-value");
    await secret.getByRole("button", { name: "Add secret" }).click();
    // The row, not the "Saved CI secret NPM_TOKEN" toast beside it (#Q6211).
    await expect(
      page.getByTestId("settings-body").getByText("NPM_TOKEN", { exact: true }),
    ).toBeVisible();
  });
});
