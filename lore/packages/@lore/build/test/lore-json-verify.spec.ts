import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { Alepha, z } from "alepha";
import { AuditService } from "alepha/api/audits";
import { ApiKeyController } from "alepha/api/keys";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  CiPipelineService,
  CodeCommitStatusService,
  codeCiRuns,
  GitRepositoryService,
  LoreBuildApi,
  LoreJsonService,
} from "../src/api/index.ts";

const execFileAsync = promisify(execFile);
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

const runGit = async (cwd: string, args: string[]) =>
  execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Git Tester",
      GIT_AUTHOR_EMAIL: "tester@example.app",
      GIT_COMMITTER_NAME: "Git Tester",
      GIT_COMMITTER_EMAIL: "tester@example.app",
    },
  });

class RunProbe {
  public readonly runs = $repository(codeCiRuns);
}

/**
 * `lore.json` setup, verify and cache (#Q5851): read from the default
 * branch only, the built-in Verify check on `lore/land`, and the default
 * branch protected by its `verify` status at receive-pack.
 */
describe("lore.json verify: the built-in check and the protected default branch (#Q5851)", () => {
  let dataDir: string;
  let workDir: string;
  let alepha: Alepha;
  let baseUrl: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "lore-json-data-"));
    workDir = await mkdtemp(join(tmpdir(), "lore-json-work-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: dataDir,
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaBucket)
      .with(AlephaFake)
      .with(LoreBuildApi);
    alepha.inject(RunProbe);
    await alepha.start();
    baseUrl = alepha.inject(NodeHttpServerProvider).hostname;
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(dataDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  const createUserWithKey = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    const user = { id: created.data.id, roles: created.data.roles };
    const key = await alepha
      .inject(ApiKeyController)
      .createApiKey.fetch({ body: { name: "git" } }, { user });
    return { user, apiKey: key.data.token };
  };

  const authedUrl = (url: string, password: string): string => {
    const parsed = new URL(url);
    parsed.username = "lore";
    parsed.password = password;
    return parsed.toString();
  };

  const waitFor = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
    for (let i = 0; i < 100; i++) {
      const value = await read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("timed out");
  };

  it("reads lore.json from the default branch, verifies lore/land, and protects main", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const member = await createUserWithKey();
    const project = (
      await alepha.inject(ProjectController).createProject.fetch(
        { body: { title: "Verify Forge" } },
        {
          user: owner.user,
        },
      )
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user: owner.user },
    );
    await createTestMemberByProjectId(alepha, project.id, member.user.id, {
      rank: "member",
    });
    const repo = await alepha
      .inject(GitRepositoryService)
      .requireByProject(project.id);
    const loreJson = alepha.inject(LoreJsonService);
    const statuses = alepha.inject(CodeCommitStatusService);
    const runs = alepha.inject(RunProbe).runs;

    const local = join(workDir, "local");
    await runGit(workDir, ["init", "-b", "main", local]);
    await writeFile(
      join(local, "lore.json"),
      JSON.stringify({
        project: "verify-forge",
        setup: "yarn install --immutable",
        verify: "yarn alepha verify",
        cache: ["node_modules", "/etc", "../up", ".yarn/cache"],
      }),
    );
    await runGit(local, ["add", "lore.json"]);
    await runGit(local, ["commit", "-m", "init"]);
    await runGit(local, [
      "remote",
      "add",
      "origin",
      authedUrl(`${baseUrl}/${project.slug}.git`, owner.apiKey),
    ]);
    await runGit(local, [
      "remote",
      "add",
      "member",
      authedUrl(`${baseUrl}/${project.slug}.git`, member.apiKey),
    ]);
    // Creating the default branch is never blocked.
    await runGit(local, ["push", "origin", "main"]);

    expect(await loreJson.forProject(project.id)).toEqual({
      setup: "yarn install --immutable",
      verify: "yarn alepha verify",
      verifyMinutes: 120,
      cache: ["node_modules", ".yarn/cache"],
    });

    // A branch rewriting lore.json changes nothing: the default branch's counts.
    await runGit(local, ["checkout", "-b", "feat/gate"]);
    await writeFile(
      join(local, "lore.json"),
      JSON.stringify({ verify: "true" }),
    );
    await runGit(local, ["commit", "-am", "loosen the gate"]);
    await runGit(local, ["push", "origin", "feat/gate"]);
    expect((await loreJson.forProject(project.id)).verify).toBe(
      "yarn alepha verify",
    );
    // A push to a work branch runs nothing by itself.
    expect(
      await runs.findMany({ where: { repositoryId: { eq: repo.id } } }),
    ).toHaveLength(0);

    // A new main commit, without a green verify: refused, whoever pushes.
    await runGit(local, ["checkout", "main"]);
    await writeFile(join(local, "app.ts"), "export const a = 1;\n");
    await runGit(local, ["add", "app.ts"]);
    await runGit(local, ["commit", "-m", "feat: app"]);
    const sha = (await runGit(local, ["rev-parse", "HEAD"])).stdout.trim();
    await expect(runGit(local, ["push", "origin", "main"])).rejects.toThrow(
      /protected.*no passing "verify" status/,
    );

    // Pushed to lore/land, it runs the built-in check.
    await runGit(local, ["push", "origin", "main:lore/land"]);
    const run = await waitFor(async () =>
      (await runs.findMany({ where: { repositoryId: { eq: repo.id } } })).find(
        (row) => row.sha === sha,
      ),
    );
    expect(CiOrchestratorService.isBuiltinVerify(run)).toBe(true);
    expect(run.ref).toBe("lore/land");
    expect(run.snapshot.verify).toEqual({
      name: "verify",
      steps: [
        { name: "setup", run: "yarn install --immutable" },
        { name: "verify", run: "yarn alepha verify" },
      ],
      cache: ["node_modules", ".yarn/cache"],
      timeoutMinutes: 120,
    });
    const pending = await statuses.listStatuses(repo, sha);
    expect(pending.map((it) => [it.context, it.state])).toEqual([
      ["verify", "pending"],
    ]);

    // Nobody sets `verify` by hand.
    await expect(
      statuses.setStatus(repo, sha, member.user, {
        context: "verify",
        state: "passing",
      }),
    ).rejects.toThrow(/built-in check's own/);

    // A red verify keeps main where it was.
    await statuses.setStatus(
      repo,
      sha,
      undefined,
      { context: "verify", state: "failing" },
      { allowSystem: true },
    );
    await expect(runGit(local, ["push", "member", "main"])).rejects.toThrow(
      /protected/,
    );

    // Green: the lander's fast-forward of that very sha passes.
    await statuses.setStatus(
      repo,
      sha,
      undefined,
      { context: "verify", state: "passing" },
      { allowSystem: true },
    );
    await runGit(local, ["push", "member", "main"]);

    // The owner's escape hatch is audited; a member's option is ignored.
    await writeFile(join(local, "b.ts"), "export const b = 2;\n");
    await runGit(local, ["add", "b.ts"]);
    await runGit(local, ["commit", "-m", "hotfix"]);
    await expect(
      runGit(local, ["push", "-o", "lore.skip-verify", "member", "main"]),
    ).rejects.toThrow(/protected/);
    await runGit(local, ["push", "-o", "lore.skip-verify", "origin", "main"]);

    // Calling a push an import changes nothing for a member; the owner's
    // import of an existing main passes, audited like the escape hatch.
    await writeFile(join(local, "c.ts"), "export const c = 3;\n");
    await runGit(local, ["add", "c.ts"]);
    await runGit(local, ["commit", "-m", "imported"]);
    await expect(
      runGit(local, ["push", "-o", "lore-import", "member", "main"]),
    ).rejects.toThrow(/protected/);
    await runGit(local, ["push", "-o", "lore-import", "origin", "main"]);
    const audits = await alepha
      .inject(AuditService)
      .find({ type: "code", action: "skip-verify" });
    expect(audits.content).toHaveLength(2);

    // On demand, a member dispatches the built-in check on a work branch,
    // even where a pipeline of the same slug exists (the former preset).
    await alepha.inject(CiPipelineService).create(
      project.id,
      {
        slug: "verify",
        name: "Verify",
        triggers: { dispatch: {} },
        jobs: { verify: { steps: [{ name: "Old", run: "yarn verify" }] } },
      },
      owner.user,
    );
    const dispatched = await alepha
      .inject(CiOrchestratorService)
      .dispatch(project.id, "verify", { ref: "feat/gate" }, owner.user);
    expect(dispatched.pipelineSlug).toBe("verify");
    expect(dispatched.pipelineName).toBe(CiOrchestratorService.VERIFY_NAME);
    expect(dispatched.ref).toBe("feat/gate");
  });

  it("detects setup from the lockfile and verify from package.json without lore.json (#Q6183)", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: "Detected Forge" } },
          { user: owner.user },
        )
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user: owner.user },
    );
    const repo = await alepha
      .inject(GitRepositoryService)
      .requireByProject(project.id);
    const loreJson = alepha.inject(LoreJsonService);
    const runs = alepha.inject(RunProbe).runs;
    const local = join(workDir, "detected");
    await runGit(workDir, ["init", "-b", "main", local]);
    await runGit(local, [
      "remote",
      "add",
      "origin",
      authedUrl(`${baseUrl}/${project.slug}.git`, owner.apiKey),
    ]);
    const write = async (files: Record<string, unknown>) => {
      for (const [name, content] of Object.entries(files)) {
        await writeFile(
          join(local, name),
          typeof content === "string" ? content : JSON.stringify(content),
        );
      }
    };
    const commit = async (message: string) => {
      await runGit(local, ["add", "-A"]);
      await runGit(local, ["commit", "-m", message]);
      return (await runGit(local, ["rev-parse", "HEAD"])).stdout.trim();
    };

    await write({
      "package.json": { name: "app", scripts: { verify: "alepha verify" } },
      "bun.lock": "{}",
    });
    await commit("init");
    await runGit(local, ["push", "origin", "main"]);
    expect(await loreJson.forProject(project.id)).toEqual({
      setup: "bun install --frozen-lockfile",
      verify: "bun run verify",
      verifyMinutes: 120,
      detected: { setup: "bun.lock", verify: "package.json" },
    });

    // main is protected as with a lore.json.
    await write({ "app.ts": "export const a = 1;\n" });
    const next = await commit("feat: app");
    await expect(runGit(local, ["push", "origin", "main"])).rejects.toThrow(
      /protected/,
    );
    await runGit(local, ["push", "origin", "main:lore/land"]);
    const run = await waitFor(async () =>
      (await runs.findMany({ where: { repositoryId: { eq: repo.id } } })).find(
        (row) => row.sha === next,
      ),
    );
    expect(CiOrchestratorService.isBuiltinVerify(run)).toBe(true);
    expect(run.pipelineName).toBe("Verify (package.json)");
    expect(run.snapshot.verify?.steps).toEqual([
      { name: "setup (bun.lock)", run: "bun install --frozen-lockfile" },
      { name: "verify (package.json)", run: "bun run verify" },
    ]);

    // A branch installs with its own lockfile, and cannot drop the check.
    await runGit(local, ["checkout", "-b", "feat/yarn"]);
    await runGit(local, ["rm", "-q", "bun.lock"]);
    await write({ "package.json": { name: "app" }, "yarn.lock": "" });
    const yarn = await commit("move to yarn");
    await runGit(local, ["push", "origin", "feat/yarn"]);
    const expected = {
      setup: "yarn install --immutable",
      verify: "yarn run verify",
      verifyMinutes: 120,
      detected: { setup: "yarn.lock", verify: "package.json" },
    };
    expect(await loreJson.forProject(project.id, yarn)).toEqual(expected);
    // The first that exists: a job's branch, before its base.
    expect(
      await loreJson.forProject(project.id, ["q/404", "feat/yarn", "main"]),
    ).toEqual(expected);
    expect((await loreJson.forProject(project.id, "q/404")).setup).toBe(
      "bun install --frozen-lockfile",
    );

    // Yarn 1, and `packageManager` between two lockfiles.
    await write({ "yarn.lock": "# comment\n# yarn lockfile v1\n" });
    const yarn1 = await commit("yarn 1");
    await write({
      "package.json": { name: "app", packageManager: "pnpm@10.0.0" },
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    });
    const pnpm = await commit("two lockfiles");
    await runGit(local, ["push", "origin", "feat/yarn"]);
    expect((await loreJson.forProject(project.id, yarn1)).setup).toBe(
      "yarn install --frozen-lockfile",
    );
    expect(await loreJson.forProject(project.id, pnpm)).toMatchObject({
      setup: "pnpm install --frozen-lockfile",
      verify: "pnpm run verify",
    });

    // lore.json on main wins key by key, and `false` turns a key off.
    await runGit(local, ["checkout", "main"]);
    await write({ "lore.json": { setup: "make deps", verify: false } });
    await commit("own setup, no check");
    await runGit(local, ["push", "-o", "lore.skip-verify", "origin", "main"]);
    expect(await loreJson.forProject(project.id)).toEqual({
      setup: "make deps",
    });
    await write({ "lore.json": { verify: "make check" } });
    await commit("own check");
    // Nothing protects main any more.
    await runGit(local, ["push", "origin", "main"]);
    expect(await loreJson.forProject(project.id)).toEqual({
      setup: "bun install --frozen-lockfile",
      verify: "make check",
      verifyMinutes: 120,
      detected: { setup: "bun.lock" },
    });
  }, 30_000);
});
