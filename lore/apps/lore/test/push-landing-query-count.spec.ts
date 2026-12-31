import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  CiOrchestratorService,
  CiPipelineService,
  CodeCommitIndex,
  codeCommits,
  GitRepositoryService,
  LoreCodeForgeProvider,
} from "@lore/build/api";
import { ciDispatched } from "@lore/build/testing";
import {
  MachineCommandTransport,
  ProjectCapabilityController,
  projectEvents,
  ProjectRepositoryService,
} from "@lore/core/api";
import { createTestMachine, setTestRunners } from "@lore/core/testing/machines";
import { quests } from "@lore/plan/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { audits } from "alepha/api/audits";
import { ApiKeyController } from "alepha/api/keys";
import { AlephaApiUsers } from "alepha/api/users";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

const run = promisify(execFile);

class Rows {
  public readonly quests = $repository(quests);
  public readonly events = $repository(projectEvents);
  public readonly audits = $repository(audits);
  public readonly commits = $repository(codeCommits);
}

class SilentTransport extends MachineCommandTransport {
  public override async push(): Promise<boolean> {
    return true;
  }
}

/**
 * A push to the default branch, over git's own protocol, that lands a stack
 * of quests (#Q6696): the landing job's fast-forward. One of 14 quests ran
 * 161 queries, several per quest and one per commit.
 */
describe("a push landing many quests", () => {
  const LANDED = 15;
  let alepha: Alepha;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lore-push-landing-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: join(dir, "data"),
        APP_SECRET: "test-secret-for-the-push-landing-spec",
      },
    })
      .with({ provide: MachineCommandTransport, use: SilentTransport })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaBucket)
      .with(RuntimeViolationRecorder);
    bootLore(alepha, ["api"]);
    alepha.inject(TestEntityRepositories);
    alepha.inject(Rows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it("lands each once and indexes its commits, repeating no query per quest or per commit", async ({
    expect,
  }) => {
    const rows = alepha.inject(Rows);
    const project = await createTestProject(alepha, { title: "Acme" });
    const owner = { id: project.createdBy!, roles: ["user"] };
    await alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user: owner },
    );
    const repository = (await alepha
      .inject(GitRepositoryService)
      .findByProject(project.id))!;
    const baseUrl = alepha.inject(NodeHttpServerProvider).hostname;
    await alepha.inject(ProjectRepositoryService).connectAccountless({
      projectId: project.id,
      user: owner,
      provider: "lore",
      baseUrl,
      repository: await alepha
        .inject(LoreCodeForgeProvider)
        .getProjectRepository(project.id, { id: repository.id }, { baseUrl }),
      cloneUrl: `${baseUrl}/${project.slug}.git`,
    });
    for (const slug of ["runner-1", "runner-2"]) {
      const machine = await createTestMachine(alepha, {
        projectId: project.id,
        slug,
      });
      await setTestRunners(alepha, machine.id, {
        lanes: { write: 2, read: 1, chat: 1 },
      });
    }
    await alepha.inject(CiPipelineService).create(
      project.id,
      {
        slug: "verify",
        name: "Verify",
        triggers: { push: { branches: ["main"] } },
        jobs: {
          lint: { steps: [{ name: "Lint", run: "echo lint" }] },
          test: { steps: [{ name: "Test", run: "echo test" }] },
          build: {
            needs: ["lint", "test"],
            steps: [{ name: "Build", run: "echo build" }],
          },
        },
      },
      owner,
    );
    const { token } = (
      await alepha
        .inject(ApiKeyController)
        .createApiKey.fetch({ body: { name: "push" } }, { user: owner })
    ).data;

    const work = join(dir, "work");
    const git = async (...args: string[]) =>
      (
        await run("git", args, {
          cwd: args[0] === "init" ? dir : work,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: "0",
            GIT_AUTHOR_NAME: "Ada",
            GIT_AUTHOR_EMAIL: "ada@example.app",
            GIT_COMMITTER_NAME: "Ada",
            GIT_COMMITTER_EMAIL: "ada@example.app",
          },
        })
      ).stdout.trim();
    const url = `${baseUrl.replace("://", `://x-lore:${encodeURIComponent(token)}@`)}/${project.slug}/${repository.slug}.git`;
    await git("init", "-q", "-b", "main", work);
    await git("commit", "-q", "--allow-empty", "-m", "start");
    await git("push", "-q", url, "main");

    // Two members completed them: each entry keeps its own account.
    const other = await alepha.inject(TestEntityRepositories).users.create({});
    const at = "2026-12-20T09:00:00.000Z";
    const landing: Array<
      Awaited<ReturnType<typeof createTestQuest>> & { sha: string }
    > = [];
    for (let i = 0; i < LANDED; i++) {
      const quest = await createTestQuest(alepha, project, {
        title: `Landing ${i}`,
      });
      const completedBy = i % 2 === 0 ? owner.id : other.id;
      await rows.quests.updateById(quest.id, {
        acceptedAt: at,
        completedAt: at,
        landingAt: at,
        completedBy,
      });
      await git(
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        `feat: part ${i} (#Q${quest.shortId})`,
      );
      landing.push({
        ...quest,
        completedBy,
        sha: await git("rev-parse", "HEAD"),
      });
    }

    const violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    violations.clear();
    await git("push", "-q", url, "main");
    violations.expectNone("db.repeated-query");
    violations.expectNone("db.too-many-queries");

    for (const quest of landing) {
      const row = await rows.quests.getById(quest.id);
      expect(row.landingAt ?? null).toBeNull();
      expect(row.completedAt).toBe(at);
      expect(row.commits?.map((it) => [it.sha, it.message])).toEqual([
        [
          quest.sha,
          `feat: part ${landing.indexOf(quest)} (#Q${quest.shortId})`,
        ],
      ]);
      expect(row.history.filter((it) => it.action === "landed")).toEqual([
        expect.objectContaining({ by: quest.completedBy }),
      ]);

      const events = await rows.events.findMany({
        where: {
          projectId: { eq: project.id },
          name: { eq: "quest.status_changed" },
          subjectId: { eq: String(quest.shortId) },
        },
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        actorId: quest.completedBy,
        fields: { from: "landing", to: "completed", title: quest.title },
      });

      const recorded = await rows.audits.findMany({
        where: {
          type: { eq: "quest" },
          action: { eq: "commit" },
          resourceId: { eq: String(quest.shortId) },
        },
      });
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        userId: owner.id,
        scopeId: String(project.id),
        metadata: { shas: [quest.sha], pushed: true },
      });
    }

    // The newest commits are indexed before the push answers.
    const indexed = await rows.commits.findMany({
      where: { repositoryId: { eq: repository.id } },
    });
    const shas = indexed.map((it) => it.sha);
    for (const quest of landing.slice(-CodeCommitIndex.PUSH_INLINE)) {
      expect(shas).toContain(quest.sha);
    }
    await ciDispatched(alepha);
    const ciRuns = (
      await alepha.inject(CiOrchestratorService).listRuns(project.id, {})
    ).filter((it) => it.sha === landing.at(-1)?.sha);
    expect(ciRuns).toHaveLength(1);
    expect(ciRuns[0].status).toBe("running");
  });
});
