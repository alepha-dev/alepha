import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CodePushRecorder,
  GitRepositoryService,
  LocalGitBackend,
} from "@lore/build/api";
import { ProjectCapabilityController } from "@lore/core/api";
import { quests } from "@lore/plan/schemas";
import { ArtifactController, LiveQuestController } from "@lore/ship/api";
import { packedArtifact } from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Rows {
  public readonly quests = $repository(quests);
}

/**
 * On a real Lore Git repository and through the endpoints a deploy and
 * `lore commits push` call (#Q6468).
 */
describe("a landing quest on Lore Git (#Q6468)", () => {
  let alepha: Alepha;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lore-landing-mention-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: join(dir, "data"),
        APP_SECRET: "test-secret-for-the-landing-mention-spec",
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaBucket);
    bootLore(alepha, ["api"]);
    alepha.inject(TestEntityRepositories);
    alepha.inject(Rows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const setup = async () => {
    const project = await createTestProject(alepha, { title: "Acme" });
    const user = { id: project.createdBy!, roles: ["user"] };
    for (const key of ["build", "ship"] as const) {
      await alepha
        .inject(ProjectCapabilityController)
        .setCapability.run(
          { params: { projectId: project.id, key }, body: { enabled: true } },
          { user },
        );
    }
    const repository = (await alepha
      .inject(GitRepositoryService)
      .findByProject(project.id))!;
    const bare = alepha.inject(LocalGitBackend).pathOf(repository.backendRef);
    const work = join(dir, "work");
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: args[0] === "init" ? dir : work,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Lore",
          GIT_AUTHOR_EMAIL: "lore@noreply.localhost",
          GIT_COMMITTER_NAME: "Lore",
          GIT_COMMITTER_EMAIL: "lore@noreply.localhost",
        },
      }).trim();
    git("init", "-q", "-b", "main", work);
    const commit = (message: string) => {
      git("commit", "-q", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD");
    };
    const publish = () =>
      git("push", "-q", "--force", bare, "refs/heads/*:refs/heads/*");
    /** The default branch moved to its tip by a push Lore recorded. */
    const pushMain = async (from: string) => {
      publish();
      const line = (text: string) =>
        `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
      await alepha.inject(CodePushRecorder).record(
        {
          repository,
          repoPath: repository.slug,
          user: user as never,
          commands: [
            {
              ref: "refs/heads/main",
              oldId: from,
              newId: git("rev-parse", "main"),
            },
          ],
          capabilities: ["report-status"],
          pushOptions: [],
        },
        new TextEncoder().encode(
          `${line("unpack ok\n")}${line("ok refs/heads/main\n")}0000`,
        ),
      );
    };
    const body = (numbers: number[]) => ({
      commitSha: git("rev-parse", "main"),
      quests: { version: 1 as const, numbers, complete: true },
      branch: "main",
      defaultBranch: "main",
    });
    const commitsPush = (numbers: number[]) =>
      alepha.inject(LiveQuestController).pushCommitQuests.run(
        {
          params: { projectId: project.id },
          body: { ...body(numbers), walked: [] },
        },
        { user },
      );
    const deploy = async (numbers: number[]) =>
      alepha.inject(ArtifactController).pushArtifact.run(
        {
          params: { projectId: project.id },
          body: {
            ...body(numbers),
            app: "my-app",
            tag: "latest",
            file: await packedArtifact(),
          },
        },
        { user },
      );
    const landing = async (branch?: string) => {
      const quest = await createTestQuest(alepha, project, {});
      const at = new Date().toISOString();
      await alepha.inject(Rows).quests.updateById(quest.id, {
        acceptedAt: at,
        completedAt: at,
        landingAt: at,
        ...(branch ? { branch } : {}),
      });
      return quest;
    };
    const isLanding = async (quest: { id: number }) =>
      !!(await alepha.inject(Rows).quests.getById(quest.id)).landingAt;
    return {
      git,
      commit,
      publish,
      pushMain,
      commitsPush,
      deploy,
      landing,
      isLanding,
    };
  };

  it("keeps it landing on a mention, pushed or in the history, and completes it once cherry-picked, its branch still there", async ({
    expect,
  }) => {
    const w = await setup();
    const quest = await w.landing("b/98c7a39b");
    const base = w.commit("base");
    w.git("checkout", "-q", "-b", "b/98c7a39b");
    const own = w.commit(`chore: upgrade cron (#Q${quest.shortId})`);
    w.git("checkout", "-q", "main");
    const mention = w.commit(
      `chore: upgrade the rest (#Q99999)\n\nLeft out: cron (#Q${quest.shortId}).`,
    );

    await w.pushMain(base);
    expect(await w.isLanding(quest)).toBe(true);
    await w.deploy([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);
    await w.commitsPush([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);

    w.git("cherry-pick", "--allow-empty", own);
    expect(w.git("rev-parse", "main")).not.toBe(own);
    await w.pushMain(mention);
    expect(await w.isLanding(quest)).toBe(false);
  });

  it("completes it from a deploy or a commits push alone, once its commit is on the default branch", async ({
    expect,
  }) => {
    const w = await setup();
    const picked = await w.landing("b/98c7a39b");
    const merged = await w.landing();
    w.commit("base");
    w.git("checkout", "-q", "-b", "b/98c7a39b");
    const own = w.commit(`feat: one (#Q${picked.shortId})`);
    w.git("checkout", "-q", "-b", `q/${merged.shortId}`, "main");
    w.commit(`feat: two (#Q${merged.shortId})`);
    w.git("checkout", "-q", "main");
    w.publish();
    await w.deploy([picked.shortId, merged.shortId]);
    expect(await w.isLanding(picked)).toBe(true);
    expect(await w.isLanding(merged)).toBe(true);

    // The pushes themselves told Lore nothing.
    w.git("merge", "-q", "--ff-only", `q/${merged.shortId}`);
    w.publish();
    await w.commitsPush([picked.shortId, merged.shortId]);
    expect(await w.isLanding(picked)).toBe(true);
    expect(await w.isLanding(merged)).toBe(false);

    w.git("cherry-pick", "--allow-empty", own);
    w.publish();
    await w.deploy([picked.shortId, merged.shortId]);
    expect(await w.isLanding(picked)).toBe(false);
  });
});
