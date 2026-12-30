import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CodeBrowserController,
  CodeCommitIndex,
  GitRepositoryService,
  LocalGitBackend,
} from "@lore/build/api";
import { ProjectCapabilityController } from "@lore/core/api";
import { quests } from "@lore/plan/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaBucket } from "alepha/bucket";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Rows {
  public readonly quests = $repository(quests);
}

/**
 * The Code pages name the quests behind their commits (#Q4136) without
 * reading every quest of a long-lived project that has commits (#Q6648).
 */
describe("the quests of a Code page's commits (#Q6648)", () => {
  let alepha: Alepha;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lore-code-quests-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: join(dir, "data"),
        APP_SECRET: "test-secret-for-the-code-quests-spec",
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with(AlephaBucket);
    bootLore(alepha, ["api"]);
    alepha.inject(TestEntityRepositories);
    alepha.inject(RuntimeViolationRecorder);
    alepha.inject(Rows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it("reads only the quests that may hold them, on compare, log, tree-commits and blame", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha, { title: "Acme" });
    const user = { id: project.createdBy!, roles: ["user"] };
    await alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user },
    );
    const repository = (await alepha
      .inject(GitRepositoryService)
      .findByProject(project.id))!;
    const work = join(dir, "work");
    // One date per commit: in one second, their order is the shas'.
    let clock = 1_700_000_000;
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: args[0] === "init" ? dir : work,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Ada",
          GIT_AUTHOR_EMAIL: "ada@example.com",
          GIT_COMMITTER_NAME: "Ada",
          GIT_COMMITTER_EMAIL: "ada@example.com",
          GIT_AUTHOR_DATE: `${clock} +0000`,
          GIT_COMMITTER_DATE: `${clock} +0000`,
        },
      }).trim();
    git("init", "-q", "-b", "main", work);
    const commit = async (message: string, text: string) => {
      clock += 3600;
      await writeFile(join(work, "a.txt"), text);
      git("add", "-A");
      git("commit", "-q", "-m", message);
      return git("rev-parse", "HEAD");
    };
    const first = await commit("first", "1\n");
    git("branch", "old");
    const second = await commit("second", "1\n2\n");
    git(
      "push",
      "-q",
      alepha.inject(LocalGitBackend).pathOf(repository.backendRef),
      "--all",
    );
    await alepha.inject(CodeCommitIndex).walk(repository, [second], 100);

    const at = new Date().toISOString();
    const rows = alepha.inject(Rows).quests;
    const quest = (shortId: number, sha: string) => ({
      projectId: project.id,
      createdBy: project.createdBy,
      shortId,
      title: `Quest ${shortId}`,
      description: "",
      area: "general",
      priority: "medium" as const,
      history: [],
      commits: [{ sha, at }],
    });
    await rows.createMany([
      quest(1, first.slice(0, 7).toUpperCase()),
      quest(2, second),
      ...Array.from({ length: 1_050 }, (_, i) =>
        quest(i + 3, `${i.toString(16).padStart(7, "0")}${"e".repeat(33)}`),
      ),
    ]);

    const violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    violations.clear();
    const api = alepha.inject(CodeBrowserController);
    const params = { projectId: project.id };
    const as = { user: user as never };
    const numbers = (list: Array<{ number: number }>) =>
      list.map((it) => it.number);

    const compare = await api.getCodeCompare.fetch(
      { params, query: { base: "old", head: "main" } },
      as,
    );
    expect(compare.data.commits.map((it) => numbers(it.quests))).toEqual([[2]]);
    const log = await api.getCodeLog.fetch(
      { params, query: { at: "main" } },
      as,
    );
    expect(log.data.commits.map((it) => numbers(it.quests))).toEqual([
      [2],
      [1],
    ]);
    const tree = await api.getCodeTreeCommits.fetch(
      { params, body: { ref: "main", names: ["a.txt"] } },
      as,
    );
    expect(JSON.stringify(tree.data)).toContain("Quest 2");
    const blame = await api.getCodeBlame.fetch(
      { params, query: { ref: "main", path: "a.txt" } },
      as,
    );
    expect(JSON.stringify(blame.data)).toContain("Quest 1");
    expect(JSON.stringify(blame.data)).toContain("Quest 2");
    violations.expectNone("db.unbounded-read");
  });
});
