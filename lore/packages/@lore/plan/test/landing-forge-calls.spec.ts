import {
  type CodeForgeProvider,
  CodeForgeRegistry,
  type GitUnmergedCommit,
} from "@lore/core/api";
import { projectRepositories } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import type { Quest } from "../src/api/entities/quests.ts";
import { LorePlanApi, QuestController } from "../src/api/index.ts";
import { createTestProject, WorkTestEntities } from "../src/testing/index.ts";

class RepositoryRows {
  public readonly repositories = $repository(projectRepositories);
}

/**
 * A GitHub that holds `ahead` per ref off its default branch, and records
 * every question. Any other ref is a 404, as GitHub answers it.
 */
class FakeForge {
  public readonly asked: string[] = [];
  public readonly ahead = new Map<string, GitUnmergedCommit[]>();
  public failing = false;
  public reachable = true;

  public readonly provider = {
    id: "github",
    label: "GitHub",
    compareCommits: async (_row: unknown, _base: string, head: string) => {
      this.asked.push(`compare ${head}`);
      if (this.failing)
        throw new HttpError({ status: 429 }, { message: "slow" });
      const commits = this.reachable ? this.ahead.get(head) : undefined;
      if (!commits) throw new HttpError({ status: 404 }, { message: "no ref" });
      return { aheadBy: commits.length, behindBy: 0, aheadCommits: commits };
    },
    branchHead: async (_row: unknown, branch: string) => {
      this.asked.push(`head ${branch}`);
      return this.reachable ? "f".repeat(40) : undefined;
    },
  } as unknown as CodeForgeProvider;
}

/**
 * Completing a quest waits on the project's forge, one HTTP call per
 * question: it asks each comparison once, and checks the default branch once
 * (#Q6528).
 */
describe("completing a quest asks its forge each question once (#Q6528)", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.inject(WorkTestEntities);
    alepha.inject(RepositoryRows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const BRANCH = "b/1a2b3c4d";

  const setup = async () => {
    const project = await createTestProject(alepha);
    const owner: UserAccountToken = { id: project.createdBy, roles: ["user"] };
    const rows = alepha.inject(WorkTestEntities);
    const forge = new FakeForge();
    alepha.inject(CodeForgeRegistry).register(forge.provider);
    await rows.projects.updateById(project.id, {
      repositoryProvider: "github",
    });
    await alepha.inject(RepositoryRows).repositories.create({
      projectId: project.id,
      codeProvider: "github",
      repositoryId: 1,
      owner: "acme",
      name: "shop",
      fullPath: "acme/shop",
      defaultBranch: "main",
      connectedAt: "2026-12-01T10:00:00.000Z",
    });
    const quests = alepha.inject(QuestController);
    const accepted = async (fields: Partial<Quest> = {}) => {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title: "It",
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
      await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
      return await rows.quests.updateById(quest.id, fields);
    };
    const complete = async (quest: Quest) => {
      forge.asked.length = 0;
      const done = await quests.completeQuest(
        { params: { id: quest.id }, body: {} },
        { user: owner },
      );
      return done.metadata.status;
    };
    return { forge, accepted, complete };
  };

  it("reads a run's shared branch from one comparison", async ({ expect }) => {
    const { forge, accepted, complete } = await setup();
    const quest = await accepted({ branch: BRANCH });
    forge.ahead.set(BRANCH, [
      { sha: "a".repeat(40), message: `fix: it (#Q${quest.shortId})` },
    ]);

    expect(await complete(quest)).toBe("landing");
    expect(forge.asked).toEqual([`compare ${BRANCH}`]);
  });

  it("checks the default branch once, however many refs are missing", async ({
    expect,
  }) => {
    const { forge, accepted, complete } = await setup();
    const at = "2026-12-20T10:00:00.000Z";
    const shas = ["a".repeat(40), "b".repeat(40)];
    const quest = await accepted({
      branch: BRANCH,
      commits: shas.map((sha) => ({ sha, at, by: undefined })) as never,
    });

    expect(await complete(quest)).toBe("completed");
    expect(forge.asked).toEqual([
      `compare ${BRANCH}`,
      "head main",
      `compare q/${quest.shortId}`,
      ...shas.map((sha) => `compare ${sha}`),
    ]);
  });

  it("asks again on the next completion", async ({ expect }) => {
    const { forge, accepted, complete } = await setup();
    const [first, second] = [
      await accepted({ branch: BRANCH }),
      await accepted({ branch: BRANCH }),
    ];
    expect(await complete(first)).toBe("completed");

    forge.ahead.set(BRANCH, [
      { sha: "a".repeat(40), message: `fix: it (#Q${second.shortId})` },
    ]);
    expect(await complete(second)).toBe("landing");
    expect(forge.asked).toEqual([`compare ${BRANCH}`]);
  });

  it("leaves the quest landing when the forge does not answer, or no longer shows the repository", async ({
    expect,
  }) => {
    const { forge, accepted, complete } = await setup();
    forge.failing = true;
    expect(await complete(await accepted())).toBe("landing");

    forge.failing = false;
    forge.reachable = false;
    expect(await complete(await accepted())).toBe("landing");
  });
});
