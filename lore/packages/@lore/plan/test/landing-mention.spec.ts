import { CommitReferenceRegistry, GitBranchRegistry } from "@lore/core/api";
import { Alepha, AlephaError } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import type { Quest } from "../src/api/entities/quests.ts";
import {
  EpicController,
  LorePlanApi,
  QuestController,
  QuestLandingService,
} from "../src/api/index.ts";
import { createTestProject, WorkTestEntities } from "../src/testing/index.ts";

interface Commit {
  sha: string;
  message: string;
}

const LANDING_AT = "2026-12-28T20:53:37.000Z";
const sha = (char: string) => char.repeat(40);

describe("a landing quest that is only mentioned (#Q6468)", () => {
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
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /**
   * A project whose repository holds `ahead` per ref (a branch or a sha) off
   * the default branch, and `since` on the default branch only.
   */
  const setup = async () => {
    const project = await createTestProject(alepha);
    const owner: UserAccountToken = { id: project.createdBy, roles: ["user"] };
    const rows = alepha.inject(WorkTestEntities);
    const repository = {
      down: false,
      ahead: new Map<string, Commit[] | undefined>(),
      since: undefined as Commit[] | undefined,
    };
    const has = async (_projectId: number, ref: string) => {
      if (repository.down) throw new AlephaError("GitHub answered 502");
      return repository.ahead.has(ref);
    };
    const branches = alepha.inject(GitBranchRegistry);
    branches.register(async (projectId, ref) => has(projectId, ref));
    branches.registerCommitChecker(async (projectId, ref) =>
      has(projectId, ref),
    );
    branches.registerCommitsReader(async (_projectId, ref) =>
      repository.ahead.get(ref),
    );
    branches.registerDefaultCommitsReader(async () => repository.since);

    const landing = async (fields: Partial<Quest> = {}) => {
      const quest = await alepha.inject(QuestController).createQuest(
        {
          body: {
            projectId: project.id,
            title: "Landing",
            area: "general",
            priority: "medium",
            ...(fields.epicId ? { epicId: fields.epicId } : {}),
          },
        },
        { user: owner },
      );
      return await rows.quests.updateById(quest.id, {
        acceptedAt: LANDING_AT,
        completedAt: LANDING_AT,
        landingAt: LANDING_AT,
        ...fields,
      });
    };
    const landed = (numbers: number[], commits?: Commit[]) =>
      alepha.inject(CommitReferenceRegistry).landed({
        projectId: project.id,
        commitSha: sha("f"),
        branch: "main",
        numbers,
        ...(commits ? { commits } : {}),
      });
    const isLanding = async (quest: { id: number }) =>
      !!(await rows.quests.getById(quest.id)).landingAt;
    return { project, owner, rows, repository, landing, landed, isLanding };
  };

  it("stays landing on a whole history or a commit body that names it, and lands with the commit that carries it", async ({
    expect,
  }) => {
    const w = await setup();
    const quest = await w.landing({ branch: "b/98c7a39b" });
    const own = {
      sha: sha("a"),
      message: `chore: upgrade cron (#Q${quest.shortId})`,
    };
    const mention = {
      sha: sha("b"),
      message: `chore: upgrade the rest (#Q99999)\n\nLeft out:\n* ${own.message}`,
    };
    w.repository.ahead.set("b/98c7a39b", [own]);
    w.repository.since = [mention];

    await w.landed([quest.shortId, 99_999]);
    expect(await w.isLanding(quest)).toBe(true);
    await w.landed([quest.shortId, 99_999], [mention]);
    expect(await w.isLanding(quest)).toBe(true);

    // Cherry-picked: another sha, its source branch still there.
    await w.landed([quest.shortId], [{ ...own, sha: sha("c") }]);
    expect(await w.isLanding(quest)).toBe(false);
  });

  it("lands on a whole history once the default branch holds a copy of each of its commits", async ({
    expect,
  }) => {
    const w = await setup();
    const quest = await w.landing();
    const ref = `(#Q${quest.shortId})`;
    const branch = `q/${quest.shortId}`;
    const first = { sha: sha("a"), message: `feat: one ${ref}` };
    const second = { sha: sha("b"), message: `fix: two ${ref}\n\nWhy.` };
    w.repository.ahead.set(branch, [second, first]);

    // Taken up again after its first commit landed: its number is in the
    // history for good, and the second commit is not.
    w.repository.since = [{ ...first, sha: sha("c") }];
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);

    // The default branch cannot be listed.
    w.repository.since = undefined;
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);

    // One squash took both, listing them in its body.
    w.repository.since = [
      {
        sha: sha("d"),
        message: `Both (#7)\n\n* ${first.message}\n\n* fix: two ${ref}\n\nWhy.`,
      },
    ];
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(false);
  });

  it("is not held by another quest's commit that mentions it, nor by a merge, on the branch that is kept", async ({
    expect,
  }) => {
    const w = await setup();
    const dropped = {
      sha: sha("d"),
      message: "feat: dropped (#Q99999)\n\nUnlike #QN.",
    };
    const quest = await w.landing({
      branch: "b/98c7a39b",
      // Lore Git records a commit on every quest it names.
      commits: [{ sha: dropped.sha, at: LANDING_AT }],
    });
    dropped.message = dropped.message.replace("#QN", `#Q${quest.shortId}`);
    const own = { sha: sha("a"), message: `feat: it (#Q${quest.shortId})` };
    const merge = { sha: sha("e"), message: "Merge branch 'main' into b" };
    w.repository.ahead.set("b/98c7a39b", [merge, dropped, own]);
    w.repository.ahead.set(dropped.sha, [dropped]);
    w.repository.since = [];
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);
    w.repository.since = [{ ...own, sha: sha("c") }];
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(false);

    // Its branch is gone: the recorded commit is the other quest's too.
    const other = await w.landing({
      commits: [{ sha: sha("b"), at: LANDING_AT }],
    });
    w.repository.ahead.set(sha("b"), [
      { sha: sha("b"), message: `feat: x (#Q99999)\n\n#Q${other.shortId}` },
    ]);
    await w.landed([other.shortId]);
    expect(await w.isLanding(other)).toBe(false);
  });

  it("stays landing while the repository does not answer, or cannot list its branch, and lands once nothing is left off the default branch", async ({
    expect,
  }) => {
    const w = await setup();
    const quest = await w.landing();
    w.repository.down = true;
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);
    w.repository.down = false;
    w.repository.ahead.set(`q/${quest.shortId}`, undefined);
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);
    w.repository.ahead.clear();
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(false);
  });

  it("reads the recorded commit when no branch holds its work, whatever commit mentioned it since", async ({
    expect,
  }) => {
    const w = await setup();
    const recorded = sha("a");
    const quest = await w.landing({
      commits: [
        { sha: recorded.slice(0, 10), at: "2026-12-28T20:50:00.000Z" },
        // The push that mentions it is on its trail, as GitHub's push does.
        { sha: sha("b"), at: "2026-12-28T21:00:00.000Z", source: "github" },
      ],
    });
    const own = { sha: recorded, message: "fix: stranded" };
    w.repository.ahead.set(recorded.slice(0, 10), [own]);
    w.repository.since = [{ sha: sha("b"), message: "docs: other" }];
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(true);

    w.repository.since = [{ sha: sha("c"), message: own.message }];
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(false);
  });

  it("reads an epic's quest on its e/<n>, and leaves a reworded older commit out once its branch's copy landed", async ({
    expect,
  }) => {
    const w = await setup();
    const epics = alepha.inject(EpicController);
    const epic = await epics.createEpic(
      { params: { projectId: w.project.id }, body: { title: "Epic" } },
      { user: w.owner },
    );
    const quest = await w.landing({
      epicId: epic.id,
      commits: [{ sha: sha("e"), at: "2026-12-28T20:50:00.000Z" }],
    });
    await w.rows.epics.updateById(epic.id, { status: "landing" });
    const status = async () => (await w.rows.epics.getById(epic.id)).status;
    const own = { sha: sha("a"), message: `feat: it (#Q${quest.shortId})` };
    w.repository.ahead.set(`e/${epic.number}`, [
      own,
      { sha: sha("b"), message: "feat: another quest's (#Q99999)" },
    ]);
    // Pushed before the commit was amended.
    w.repository.ahead.set(sha("e"), [
      { sha: sha("e"), message: `wip: it (#Q${quest.shortId})` },
    ]);
    w.repository.since = [];
    await w.landed([quest.shortId]);
    expect(await status()).toBe("landing");

    w.repository.since = [{ ...own, sha: sha("c") }];
    await w.landed([quest.shortId]);
    expect(await w.isLanding(quest)).toBe(false);
    expect(await status()).toBe("completed");
  });

  it("tells the quests a subject carries from those it mentions", ({
    expect,
  }) => {
    const carried = (message: string) =>
      QuestLandingService.carriedBy(message).sort((a, b) => a - b);
    expect(carried("fix: it (#Q12)")).toEqual([12]);
    expect(carried("fix: it (#Q12, #E3)\n\nAs #Q9 said.")).toEqual([12]);
    expect(carried("docs: it (#Q12 #Q13)")).toEqual([12, 13]);
    expect(carried("fix: it (#Q12) (#345)")).toEqual([12]);
    expect(carried("fix: replay #Q9 (#Q12)")).toEqual([12]);
    expect(carried("fix: it (follow-up of #Q9) (#Q12)")).toEqual([12]);
    expect(carried("#Q12: fix it")).toEqual([12]);
    expect(carried("[#Q12] fix it (again)")).toEqual([12]);
    expect(carried("chore: refresh yarn.lock #Q12")).toEqual([12]);
    expect(carried("chore: refresh #Q12 (#345)")).toEqual([12]);
    // The only quest named, in passing.
    expect(carried('Revert "fix: it (#Q12)"')).toEqual([]);
    expect(carried("docs: why #Q12 waits (#E3)")).toEqual([]);
    // Several, none of them set apart: nobody can say.
    expect(carried("fix #Q12 as #Q9 did")).toEqual([]);
    expect(carried("fix: it (#345)\n\n#Q12")).toEqual([]);
    expect(carried("fix: it")).toEqual([]);
    expect(carried("")).toEqual([]);
    expect(carried(")")).toEqual([]);
  });
});
