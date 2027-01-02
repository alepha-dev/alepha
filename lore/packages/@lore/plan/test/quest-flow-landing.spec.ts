import {
  CommitReferenceRegistry,
  GitBranchRegistry,
  Lander,
  PromptRegistry,
} from "@lore/core/api";
import { hostJobs } from "@lore/core/schemas";
import { Alepha, AlephaError } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { $repository, AlephaOrm } from "alepha/orm";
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
import { landPromptText } from "../src/api/prompts/landPrompt.ts";
import { createTestProject, WorkTestEntities } from "../src/testing/index.ts";

class LandingJobRows {
  public readonly jobs = $repository(hostJobs);
}

describe("Quest Flow: branch-native Lander discovery & commit-based landing completion (#E241, #Q5714)", () => {
  let alepha: Alepha;
  let logs: MemoryDestinationProvider;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "warn", DATABASE_URL: ":memory:" },
    });
    alepha.with({
      provide: LogDestinationProvider,
      use: MemoryDestinationProvider,
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.inject(WorkTestEntities);
    alepha.inject(LandingJobRows);
    await alepha.start();
    logs = alepha.inject(MemoryDestinationProvider);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const ownerToken = (project: { createdBy: string }): UserAccountToken => ({
    id: project.createdBy,
    roles: ["user"],
  });

  /**
   * The commits of a push that lands these quests, one each.
   */
  const carrying = (shortIds: number[]) =>
    shortIds.map((shortId) => ({
      sha: "9".repeat(40),
      message: `feat: it (#Q${shortId})`,
    }));

  it("discovers landing e/<n> and q/<id> branches and completes them when commits land on main", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const epics = alepha.inject(EpicController);
    const repos = alepha.inject(WorkTestEntities);
    const landing = alepha.inject(QuestLandingService);
    const commitRefs = alepha.inject(CommitReferenceRegistry);

    const loose = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Loose landing quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    const now = new Date().toISOString();
    await repos.quests.updateById(loose.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
    });

    const epic = await epics.createEpic(
      {
        params: { projectId: project.id },
        body: { title: "Landing Epic" },
      },
      { user: owner },
    );
    await epics.setEpicStatus(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: owner },
    );
    const epicQuest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Epic child landing quest",
          area: "general",
          priority: "medium",
          epicId: epic.id,
        },
      },
      { user: owner },
    );
    await repos.quests.updateById(epicQuest.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
    });
    await repos.epics.updateById(epic.id, { status: "landing" });

    // Discover both branches without any PR rows.
    const discovered = await landing.discoverLandingBranches(project.id);
    expect(discovered).toEqual([
      {
        branch: `e/${epic.number}`,
        quests: [
          { shortId: epicQuest.shortId, title: "Epic child landing quest" },
        ],
        epic: { number: epic.number, title: "Landing Epic" },
      },
      {
        branch: `q/${loose.shortId}`,
        quests: [{ shortId: loose.shortId, title: "Loose landing quest" }],
      },
    ]);

    // Simulate Lander fast-forwarding lore/land -> main with commits naming both quests.
    await commitRefs.landed({
      projectId: project.id,
      commitSha: "b".repeat(40),
      branch: "main",
      numbers: [loose.shortId, epicQuest.shortId],
    });

    const updatedLoose = await quests.getQuestByShortId(
      { params: { projectId: project.id, shortId: loose.shortId } },
      { user: owner },
    );
    expect(updatedLoose.metadata.status).toBe("completed");
    expect(updatedLoose.landingAt).toBeUndefined();

    const updatedEpic = await epics.getEpicByNumber(
      { params: { projectId: project.id, number: epic.number } },
      { user: owner },
    );
    expect(updatedEpic.status).toBe("completed");

    // Nothing left to land.
    expect(await landing.discoverLandingBranches(project.id)).toEqual([]);
  });

  it("moves completed quests with unmerged Quest Flow branches into landing or review, while non-code quests complete directly (#E243, #Q5739)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const epics = alepha.inject(EpicController);
    const repos = alepha.inject(WorkTestEntities);
    const gitBranches = alepha.inject(GitBranchRegistry);

    await repos.projects.updateById(project.id, { repositoryProvider: "lore" });

    const unmergedBranches = new Set<string>();
    gitBranches.register(async (projectId, branch) => {
      return projectId === project.id && unmergedBranches.has(branch);
    });

    // 1. Non-code loose quest (no branch) -> completes directly
    const nonCode = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Non-code task",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: nonCode.id } }, { user: owner });
    const completedNonCode = await quests.completeQuest(
      { params: { id: nonCode.id }, body: {} },
      { user: owner },
    );
    expect(completedNonCode.metadata.status).toBe("completed");
    expect(completedNonCode.landingAt).toBeUndefined();

    // 2. Code loose quest with unmerged q/<id> -> enters landing
    const codeLoose = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Code loose quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: codeLoose.id } }, { user: owner });
    unmergedBranches.add(`q/${codeLoose.shortId}`);
    const landingLoose = await quests.completeQuest(
      { params: { id: codeLoose.id }, body: {} },
      { user: owner },
    );
    expect(landingLoose.metadata.status).toBe("landing");
    expect(landingLoose.landingAt).toBeDefined();

    // 3. Epic quest with unmerged e/<n> -> quest & epic enter landing
    const epic = await epics.createEpic(
      {
        params: { projectId: project.id },
        body: { title: "Branch Epic" },
      },
      { user: owner },
    );
    await epics.setEpicStatus(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: owner },
    );
    const epicQuest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Epic code quest",
          area: "general",
          priority: "medium",
          epicId: epic.id,
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: epicQuest.id } }, { user: owner });
    unmergedBranches.add(`e/${epic.number}`);
    const landingEpicQuest = await quests.completeQuest(
      { params: { id: epicQuest.id }, body: {} },
      { user: owner },
    );
    expect(landingEpicQuest.metadata.status).toBe("landing");
    const updatedEpic = await epics.getEpicByNumber(
      { params: { projectId: project.id, number: epic.number } },
      { user: owner },
    );
    expect(updatedEpic.status).toBe("landing");

    // 4. With reviewPolicy="always", unmerged q/<id> enters review first
    await repos.projects.updateById(project.id, { reviewPolicy: "always" });
    const reviewedQuest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Reviewed code quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest(
      { params: { id: reviewedQuest.id } },
      { user: owner },
    );
    unmergedBranches.add(`q/${reviewedQuest.shortId}`);
    const inReview = await quests.completeQuest(
      { params: { id: reviewedQuest.id }, body: {} },
      { user: owner },
    );
    expect(inReview.metadata.status).toBe("review");
    expect(inReview.reviewAt).toBeDefined();
  });

  it("a multi-quest job's work lands per quest, and a quest whose recorded commits are off the default branch goes landing, not completed (#Q5793)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const gitBranches = alepha.inject(GitBranchRegistry);
    const landing = alepha.inject(QuestLandingService);
    const commitRefs = alepha.inject(CommitReferenceRegistry);

    await repos.projects.updateById(project.id, { repositoryProvider: "lore" });

    // One job worked three quests. Its first quest went on its own `q/<id>`;
    // the second was pushed to a branch the Lander never discovers, and
    // records its commit; the third records a commit already on main.
    const unmergedBranches = new Set<string>();
    const strandedSha = "a".repeat(40);
    const mergedSha = "b".repeat(40);
    const pushedSha = "c".repeat(40);
    const asked: string[] = [];
    gitBranches.register(
      async (projectId, branch) =>
        projectId === project.id && unmergedBranches.has(branch),
    );
    gitBranches.registerCommitChecker(async (projectId, sha) => {
      asked.push(sha);
      return projectId === project.id && sha === strandedSha;
    });

    const create = async (title: string) => {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
      await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
      return quest;
    };
    const onBranch = await create("On its own q/<id>");
    const stranded = await create("Pushed to a lore/job-* branch");
    const merged = await create("Already on main");

    unmergedBranches.add(`q/${onBranch.shortId}`);
    const first = await quests.completeQuest(
      { params: { id: onBranch.id }, body: {} },
      { user: owner },
    );
    expect(first.metadata.status).toBe("landing");

    const second = await quests.completeQuest(
      {
        params: { id: stranded.id },
        body: { commits: [{ sha: strandedSha }] },
      },
      { user: owner },
    );
    expect(second.metadata.status).toBe("landing");
    expect(second.landingAt).toBeDefined();

    // A commit a push to the default branch attached is on it already: it
    // is not asked about.
    await repos.quests.updateById(merged.id, {
      commits: [
        {
          sha: pushedSha,
          at: new Date().toISOString(),
          source: "github",
        },
      ],
    });
    const third = await quests.completeQuest(
      {
        params: { id: merged.id },
        body: { commits: [{ sha: mergedSha }] },
      },
      { user: owner },
    );
    expect(third.metadata.status).toBe("completed");
    expect(third.landingAt).toBeUndefined();
    expect(asked).toContain(mergedSha);
    expect(asked).not.toContain(pushedSha);

    // The Lander lists both by their `q/<id>`: the landing run lands the
    // second from its recorded commit, since the remote has no such branch.
    expect(
      (await landing.discoverLandingBranches(project.id)).map(
        (it) => it.branch,
      ),
    ).toEqual([`q/${onBranch.shortId}`, `q/${stranded.shortId}`]);

    // Once their commits reach main, both complete.
    await commitRefs.landed({
      projectId: project.id,
      commitSha: "d".repeat(40),
      branch: "main",
      numbers: [onBranch.shortId, stranded.shortId],
      commits: carrying([onBranch.shortId, stranded.shortId]),
    });
    for (const quest of [onBranch, stranded]) {
      const after = await quests.getQuestByShortId(
        { params: { projectId: project.id, shortId: quest.shortId } },
        { user: owner },
      );
      expect(after.metadata.status).toBe("completed");
    }
    expect(await landing.discoverLandingBranches(project.id)).toEqual([]);

    // Landing stacked a copy: the recorded sha stays off main for good, so a
    // commit recorded before the quest last landed is never asked about.
    const landed = await repos.quests.findById(stranded.id);
    expect(landed?.history.some((it) => it.action === "landed")).toBe(true);
    asked.length = 0;
    expect(await landing.landsOnComplete(landed!, null, null)).toBe(false);
    expect(asked).toEqual([]);
  });

  it("a quest completed while the repository does not answer goes landing, with a warning, and one whose branch does not exist completes (#Q6371)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const gitBranches = alepha.inject(GitBranchRegistry);
    await repos.projects.updateById(project.id, {
      repositoryProvider: "github",
    });

    let down: "branches" | "commits" | undefined;
    gitBranches.register(async () => {
      if (down === "branches") throw new AlephaError("GitHub answered 502");
      return false;
    });
    gitBranches.registerCommitChecker(async () => {
      if (down === "commits") throw new AlephaError("GitHub answered 502");
      return false;
    });
    const complete = async (row: Partial<Quest>) => {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title: "A quest",
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
      await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
      await repos.quests.updateById(quest.id, row);
      const done = await quests.completeQuest(
        { params: { id: quest.id }, body: {} },
        { user: owner },
      );
      return done.metadata.status;
    };
    const warned = () =>
      logs.logs.filter((it) => it.message.startsWith("Quest completed as"))
        .length;
    const at = new Date().toISOString();
    const commits = [{ sha: "a".repeat(40), at }];

    expect(await complete({ branch: "b/0e2088e6", commits })).toBe("completed");
    expect(warned()).toBe(0);

    down = "branches";
    expect(await complete({ branch: "b/0e2088e6" })).toBe("landing");
    expect(warned()).toBe(1);

    // The branch is known not to exist, and the recorded commit is not known.
    down = "commits";
    expect(await complete({ commits })).toBe("landing");
    expect(warned()).toBe(2);
    expect(await complete({})).toBe("completed");
  });

  it("on a run's shared b/<job> branch, only a quest with an unmerged commit of its own goes landing (#Q6062)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const gitBranches = alepha.inject(GitBranchRegistry);

    await repos.projects.updateById(project.id, { repositoryProvider: "lore" });

    const branch = "b/19e08202";
    const strandedSha = "a".repeat(40);
    const unmerged = new Set([branch]);
    let commits: Array<{ sha: string; message: string }> | undefined;
    gitBranches.register(async (_projectId, asked) => unmerged.has(asked));
    gitBranches.registerCommitChecker(
      async (_projectId, sha) => sha === strandedSha,
    );
    gitBranches.registerCommitsReader(async (_projectId, asked) =>
      asked === branch ? commits : undefined,
    );

    const accept = async (title: string) => {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
      await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
      await repos.quests.updateById(quest.id, { branch });
      return quest;
    };
    const complete = async (
      quest: { id: number },
      body: { commits?: Array<{ sha: string }> } = {},
    ) =>
      (
        await quests.completeQuest(
          { params: { id: quest.id }, body },
          { user: owner },
        )
      ).metadata.status;

    const worked = await accept("Has its own commit");
    const premiseGone = await accept("Nothing to change");
    const recorded = await accept("Its commit is on another branch");
    const short = await accept("Recorded by a short sha");
    const unnamed = await accept("Its commit names no quest");
    const unknown = await accept("The forge does not answer");
    const ownBranch = await accept("Also on its q/<id>");

    // Nothing is recorded on the quest: only the branch says its commit.
    // A longer number that starts with another quest's is not that quest.
    commits = [
      { sha: "b".repeat(40), message: `fix: work (#Q${worked.shortId})` },
      {
        sha: "c".repeat(40),
        message: `fix: other (#Q${premiseGone.shortId}0)`,
      },
    ];
    expect(await complete(worked)).toBe("landing");
    expect(await complete(premiseGone)).toBe("completed");
    expect(await complete(recorded, { commits: [{ sha: strandedSha }] })).toBe(
      "landing",
    );

    // Recorded by a short sha, on a commit that names another quest only.
    expect(await complete(short, { commits: [{ sha: "c".repeat(7) }] })).toBe(
      "landing",
    );

    // Its own q/<id> needs no commit naming it.
    unmerged.add(`q/${ownBranch.shortId}`);
    expect(await complete(ownBranch)).toBe("landing");

    // A commit that names no quest may be anybody's.
    commits = [{ sha: "d".repeat(40), message: "fix: retry webhook" }];
    expect(await complete(unnamed)).toBe("landing");

    commits = undefined;
    expect(await complete(unknown)).toBe("landing");
  });

  it("on an epic's e/<n>, a quest with no commit of its own completes, and the epic completes once the commits it has land (#Q6193)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const epics = alepha.inject(EpicController);
    const repos = alepha.inject(WorkTestEntities);
    const gitBranches = alepha.inject(GitBranchRegistry);
    await repos.projects.updateById(project.id, { repositoryProvider: "lore" });

    let commits: Array<{ sha: string; message: string }> | undefined;
    gitBranches.register(async (_projectId, asked) => asked.startsWith("e/"));
    gitBranches.registerCommitsReader(async () => commits);

    const epicOf = async (titles: string[]) => {
      const epic = await epics.createEpic(
        { params: { projectId: project.id }, body: { title: "Mixed" } },
        { user: owner },
      );
      await epics.setEpicStatus(
        { params: { id: epic.id }, body: { status: "ready" } },
        { user: owner },
      );
      const made = [];
      for (const title of titles) {
        made.push(
          await quests.createQuest(
            {
              body: {
                projectId: project.id,
                title,
                area: "general",
                priority: "medium",
                epicId: epic.id,
              },
            },
            { user: owner },
          ),
        );
      }
      return { epic, made };
    };
    const complete = async (quest: { id: number }) => {
      await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
      return (
        await quests.completeQuest(
          { params: { id: quest.id }, body: {} },
          { user: owner },
        )
      ).metadata.status;
    };
    const statusOf = async (epic: { number: number }) =>
      (
        await epics.getEpicByNumber(
          { params: { projectId: project.id, number: epic.number } },
          { user: owner },
        )
      ).status;

    // One quest changed the repository, the others worked outside it: one
    // completed before it, one after, as the epic's last.
    const { epic, made } = await epicOf(["Before", "Changed code", "After"]);
    const [before, worked, after] = made as [
      (typeof made)[number],
      (typeof made)[number],
      (typeof made)[number],
    ];
    commits = [
      { sha: "a".repeat(40), message: `fix: it (#Q${worked.shortId})` },
    ];
    expect(await complete(before)).toBe("completed");
    expect(await complete(worked)).toBe("landing");
    expect(await complete(after)).toBe("completed");
    // The epic waits for the one that lands.
    expect(await statusOf(epic)).toBe("landing");
    await alepha.inject(CommitReferenceRegistry).landed({
      projectId: project.id,
      commitSha: "b".repeat(40),
      branch: "main",
      numbers: [worked.shortId],
      commits: carrying([worked.shortId]),
    });
    expect(await statusOf(epic)).toBe("completed");

    // A repository that cannot list the commits keeps its quest landing.
    const unknown = await epicOf(["Unknown"]);
    commits = undefined;
    expect(await complete(unknown.made[0]!)).toBe("landing");
    expect(await statusOf(unknown.epic)).toBe("landing");
  });

  it("a successful landing run does not start the next one for a source the remote holds nothing of (#Q6193)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const landing = alepha.inject(QuestLandingService);
    const lander = alepha.inject(Lander);
    const gitBranches = alepha.inject(GitBranchRegistry);
    await repos.projects.updateById(project.id, { repositoryProvider: "lore" });

    const recordedSha = "a".repeat(40);
    const present = new Map<string, boolean>();
    let unmerged = false;
    gitBranches.registerPresenceReader(async (_projectId, branch) =>
      present.get(branch),
    );
    gitBranches.registerCommitChecker(
      async (_projectId, sha) => unmerged && sha === recordedSha,
    );

    const quest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Its branch is gone",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    const now = new Date().toISOString();
    await repos.quests.updateById(quest.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
      branch: "b/28ae8ade",
      commits: [{ sha: recordedSha, at: now }],
    });
    /** Whether the end of a write job on `branch` armed the wait. */
    const armedBy = async (branch: string) => {
      await repos.projects.updateById(project.id, {
        landingDueAt: null as never,
      });
      await lander.onJobEnd({
        projectId: project.id,
        status: "succeeded",
        input: { source: { mode: "write", branch } },
      } as never);
      return !!(await repos.projects.getById(project.id)).landingDueAt;
    };
    const run = () => armedBy(Lander.LANDING_BRANCH);

    // The repository does not say: the run is tried again.
    expect(await run()).toBe(true);
    // The branch is gone, and so is the quest's own: nothing to try again.
    present.set("b/28ae8ade", false);
    expect(await run()).toBe(true);
    present.set(`q/${quest.shortId}`, false);
    expect(await run()).toBe(false);
    // A recorded commit is still off the default branch.
    unmerged = true;
    expect(await run()).toBe(true);
    unmerged = false;
    // The branch is there.
    present.set("b/28ae8ade", true);
    expect(await run()).toBe(true);
    present.set("b/28ae8ade", false);

    // The next run that starts still lists it, so it is dropped with a
    // comment, and another job's end still arms.
    expect(await landing.discoverLandingBranches(project.id)).toHaveLength(1);
    expect(await armedBy("q/1")).toBe(true);
  });

  it("dispatches every landing run on lore/land resumed, so a worktree an earlier run kept never wedges the next (#Q5745)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const prepare = alepha.inject(PromptRegistry).get("land")?.prepare;
    expect(prepare).toBeDefined();

    const loose = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Loose landing quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    const now = new Date().toISOString();
    await repos.quests.updateById(loose.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
    });

    const plan = await prepare!({
      projectId: project.id,
      startedBy: owner.id,
      text: "Land the batch.",
      items: [],
      options: {},
      source: { mode: "write" },
    } as never);
    expect(plan.workspace).toBe("land");
    expect(plan.source).toEqual({
      mode: "write",
      branch: QuestLandingService.LANDING_BRANCH,
      resume: true,
      disposable: true,
    });
    expect(plan.prompt).toContain(`q/${loose.shortId}`);
    // The prompt discards what a kept worktree holds, and never ends a run
    // that still waits on its checks.
    expect(landPromptText).toContain("git reset --hard origin/<base>");
    expect(landPromptText).toContain(
      "cherry-pick each recorded commit the base branch lacks",
    );
    expect(landPromptText).toContain(
      "Never end your turn while a verification or a CI run is still running",
    );
  });
  it("groups landing quests by their recorded branch, falls back to e/<n> and q/<id>, and waits for the job still working a branch (#Q5815)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const epics = alepha.inject(EpicController);
    const repos = alepha.inject(WorkTestEntities);
    const landing = alepha.inject(QuestLandingService);
    const gitBranches = alepha.inject(GitBranchRegistry);
    const jobs = alepha.inject(LandingJobRows).jobs;
    const prepare = alepha.inject(PromptRegistry).get("land")?.prepare;

    const at = (minute: number) =>
      new Date(Date.UTC(2026, 11, 21, 10, minute)).toISOString();
    const landingQuest = async (
      title: string,
      minute: number,
      fields: { branch?: string; epicId?: number } = {},
    ) => {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
            ...(fields.epicId ? { epicId: fields.epicId } : {}),
          },
        },
        { user: owner },
      );
      await repos.quests.updateById(quest.id, {
        acceptedAt: at(minute),
        completedAt: at(minute),
        landingAt: at(minute),
        ...(fields.branch ? { branch: fields.branch } : {}),
      });
      return quest;
    };

    const epic = await epics.createEpic(
      { params: { projectId: project.id }, body: { title: "An epic" } },
      { user: owner },
    );
    await epics.setEpicStatus(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: owner },
    );
    // One run's branch holds two quests, the second completed first; an
    // epic's quest recorded its e/<n>; a loose quest recorded nothing.
    const second = await landingQuest("Second of the run", 5, {
      branch: "b/28ae8ade",
    });
    const first = await landingQuest("First of the run", 1, {
      branch: "b/28ae8ade",
    });
    const epicQuest = await landingQuest("Of the epic", 2, {
      branch: `e/${epic.number}`,
      epicId: epic.id,
    });
    const bare = await landingQuest("Recorded nothing", 3);

    // The epic is not landing yet: its quest waits for it.
    expect(
      (await landing.discoverLandingBranches(project.id)).map(
        (it) => it.branch,
      ),
    ).toEqual(["b/28ae8ade", `q/${bare.shortId}`]);

    await repos.epics.updateById(epic.id, { status: "landing" });
    expect(await landing.discoverLandingBranches(project.id)).toEqual([
      {
        branch: `e/${epic.number}`,
        quests: [{ shortId: epicQuest.shortId, title: "Of the epic" }],
        epic: { number: epic.number, title: "An epic" },
      },
      {
        branch: "b/28ae8ade",
        // In the order they were completed, not created.
        quests: [
          { shortId: first.shortId, title: "First of the run" },
          { shortId: second.shortId, title: "Second of the run" },
        ],
      },
      {
        branch: `q/${bare.shortId}`,
        quests: [{ shortId: bare.shortId, title: "Recorded nothing" }],
      },
    ]);

    // The land prompt lists each source as its branch and its quests.
    const plan = await prepare!({
      projectId: project.id,
      startedBy: owner.id,
      text: "Land the batch.",
      items: [],
      options: {},
      source: { mode: "write" },
    } as never);
    expect(plan.prompt).toContain(
      `Branch \`b/28ae8ade\`: #Q${first.shortId} "First of the run", #Q${second.shortId} "Second of the run".`,
    );
    expect(plan.prompt).toContain(
      `Branch \`e/${epic.number}\`, epic #E${epic.number} "An epic": #Q${epicQuest.shortId} "Of the epic".`,
    );

    // A write job still working the run's branch holds it back until it
    // ends; a read job on it, or the landing job, holds nothing.
    const running = await jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "running",
      prompt: "work-loose-quests",
      input: {
        agent: "claude",
        timeoutSeconds: 600,
        source: { mode: "write", branch: "b/28ae8ade" },
      },
      queuedAt: at(0),
    });
    await jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "running",
      prompt: "land",
      input: {
        agent: "claude",
        timeoutSeconds: 600,
        source: { mode: "write", branch: "lore/land" },
      },
      queuedAt: at(0),
    });
    await jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "queued",
      prompt: "review-epic",
      input: {
        agent: "claude",
        timeoutSeconds: 600,
        source: { mode: "read", branch: `e/${epic.number}` },
      },
      queuedAt: at(0),
    });
    expect(
      (await landing.discoverLandingBranches(project.id)).map(
        (it) => it.branch,
      ),
    ).toEqual([`e/${epic.number}`, `q/${bare.shortId}`]);
    await jobs.updateById(running.id, { status: "succeeded" });
    expect(
      (await landing.discoverLandingBranches(project.id)).map(
        (it) => it.branch,
      ),
    ).toEqual([`e/${epic.number}`, "b/28ae8ade", `q/${bare.shortId}`]);

    // A quest a landing run dropped waits on its fix alone: the others of
    // its branch are still listed (#Q5817, #Q6940).
    await repos.quests.updateById(second.id, { tags: ["needs-answer"] });
    expect(
      (await landing.discoverLandingBranches(project.id)).find(
        (it) => it.branch === "b/28ae8ade",
      )?.quests,
    ).toEqual([{ shortId: first.shortId, title: "First of the run" }]);
    await repos.quests.updateById(second.id, { tags: [] });

    // landsOnComplete asks the recorded branch first, then the name.
    await repos.projects.updateById(project.id, { repositoryProvider: "lore" });
    const asked: string[] = [];
    gitBranches.register(async (_projectId, branch) => {
      asked.push(branch);
      return branch === "b/28ae8ade";
    });
    const row = await repos.quests.findById(first.id);
    expect(await landing.landsOnComplete(row!, null, null)).toBe(true);
    expect(asked).toEqual(["b/28ae8ade"]);
    asked.length = 0;
    const bareRow = await repos.quests.findById(bare.id);
    expect(await landing.landsOnComplete(bareRow!, null, null)).toBe(false);
    expect(asked).toEqual([`q/${bare.shortId}`]);

    // Its commits reaching main land the run's branch like any other.
    await alepha.inject(CommitReferenceRegistry).landed({
      projectId: project.id,
      commitSha: "e".repeat(40),
      branch: "main",
      numbers: [first.shortId, second.shortId],
      commits: carrying([first.shortId, second.shortId]),
    });
    expect(
      (await landing.discoverLandingBranches(project.id)).map(
        (it) => it.branch,
      ),
    ).toEqual([`e/${epic.number}`, `q/${bare.shortId}`]);
  });
  it("lands a branch quest by quest: a dropped quest keeps its epic landing until it lands too, and the land prompt stacks only the listed quests' commits (#Q5817)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const epics = alepha.inject(EpicController);
    const repos = alepha.inject(WorkTestEntities);
    const landing = alepha.inject(QuestLandingService);
    const commitRefs = alepha.inject(CommitReferenceRegistry);

    const epic = await epics.createEpic(
      { params: { projectId: project.id }, body: { title: "Six quests" } },
      { user: owner },
    );
    await epics.setEpicStatus(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: owner },
    );
    const now = new Date().toISOString();
    const made = [];
    for (const title of ["Lands", "Dropped", "Lands too"]) {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
            epicId: epic.id,
          },
        },
        { user: owner },
      );
      await repos.quests.updateById(quest.id, {
        acceptedAt: now,
        completedAt: now,
        landingAt: now,
        branch: `e/${epic.number}`,
      });
      made.push(quest);
    }
    const [first, dropped, third] = made as [
      (typeof made)[number],
      (typeof made)[number],
      (typeof made)[number],
    ];
    await repos.epics.updateById(epic.id, { status: "landing" });

    // The landing run drops one quest and tags it; the other two reach main.
    await repos.quests.updateById(dropped.id, { tags: ["needs-answer"] });
    // The others still wait to land: the epic's branch is not the held one
    // (#Q6940), and it is once only the dropped quest is left.
    const target = {
      kind: "epic" as const,
      number: epic.number,
      branch: `e/${epic.number}`,
    };
    const stateOf = async () =>
      (await landing.branchStates(project.id, [target])).get(target.branch)
        ?.state;
    expect(await stateOf()).toBe("landing");
    await commitRefs.landed({
      projectId: project.id,
      commitSha: "f".repeat(40),
      branch: "main",
      numbers: [first.shortId, third.shortId],
    });
    const status = async () =>
      (
        await epics.getEpicByNumber(
          { params: { projectId: project.id, number: epic.number } },
          { user: owner },
        )
      ).status;
    expect(await status()).toBe("landing");
    expect(await stateOf()).toBe("held");
    // Held on its fix, then listed alone once the fix removes the tag.
    expect(await landing.discoverLandingBranches(project.id)).toEqual([]);
    await repos.quests.updateById(dropped.id, { tags: [] });
    expect(await landing.discoverLandingBranches(project.id)).toEqual([
      {
        branch: `e/${epic.number}`,
        quests: [{ shortId: dropped.shortId, title: "Dropped" }],
        epic: { number: epic.number, title: "Six quests" },
      },
    ]);
    await commitRefs.landed({
      projectId: project.id,
      commitSha: "1".repeat(40),
      branch: "main",
      numbers: [dropped.shortId],
    });
    expect(await status()).toBe("completed");

    expect(landPromptText).toContain(
      "**only the commits of the quests listed for it**",
    );
    expect(landPromptText).toContain("## Dropping a quest");
    expect(landPromptText).toContain(
      "Never rewrite, rebase or push the source branch",
    );
    expect(landPromptText).toContain(
      "Delete on the remote each source branch whose quests all landed",
    );
    expect(landPromptText).toContain("- **Dropped**, one line per quest");
    expect(landPromptText).toContain("(`needs #Q<id>`)");
    expect(landPromptText).not.toContain("Skipping a source");
  });
  it("fixes a quest dropped from a b/<job> batch on b/<job>, in the run's workspace, and lists it alone in the next batch (#Q5820)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const landing = alepha.inject(QuestLandingService);
    const commitRefs = alepha.inject(CommitReferenceRegistry);
    const registry = alepha.inject(PromptRegistry);
    const now = new Date().toISOString();

    const made = [];
    for (const title of ["Landed", "Dropped"]) {
      const quest = await quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
      await repos.quests.updateById(quest.id, {
        acceptedAt: now,
        completedAt: now,
        landingAt: now,
        branch: "b/28ae8ade",
      });
      made.push(quest);
    }
    const [landed, dropped] = made as [
      (typeof made)[number],
      (typeof made)[number],
    ];
    await repos.quests.updateById(dropped.id, { tags: ["needs-answer"] });
    await commitRefs.landed({
      projectId: project.id,
      commitSha: "2".repeat(40),
      branch: "main",
      numbers: [landed.shortId],
    });

    const plan = await registry.get("work-quest")!.prepare!({
      projectId: project.id,
      startedBy: owner.id,
      text: "Fix it.",
      items: [
        {
          arg: { name: "quest", type: "quest" },
          item: { fields: { number: dropped.shortId } },
        },
      ],
      options: {},
      source: { mode: "write" },
    } as never);
    // Resumed, so leftovers the run kept there never wedge the fix (#Q6940).
    expect(plan.source).toEqual({
      mode: "write",
      branch: "b/28ae8ade",
      resume: true,
    });
    expect(plan.workspace).toBe("job-28ae8ade");

    // Once the fix removed the tag, the branch lands with that quest alone:
    // the landed one is never listed, so its commit is not stacked again.
    await repos.quests.updateById(dropped.id, { tags: [] });
    expect(await landing.discoverLandingBranches(project.id)).toEqual([
      {
        branch: "b/28ae8ade",
        quests: [{ shortId: dropped.shortId, title: "Dropped" }],
      },
    ]);
    const workQuest = registry.get("work-quest")!.text;
    expect(workQuest).toContain(
      "keeping **only the commits of quests still `landing`**",
    );
    expect(workQuest).toContain("dropped only because it needed this one");
  });

  it("tells each pushed branch's Verify and Landed from the landing state: waiting, verifying, failed, landed (#Q5792)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const lander = alepha.inject(Lander);
    const rows = alepha.inject(LandingJobRows);
    const create = (title: string) =>
      quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
    const waiting = await create("Waiting");
    const held = await create("Held");
    const landed = await create("Landed");
    const todo = await create("Todo");
    const before = "2026-12-20T10:00:00.000Z";
    await repos.quests.updateById(waiting.id, {
      acceptedAt: before,
      completedAt: before,
      landingAt: before,
    });
    await repos.quests.updateById(held.id, {
      acceptedAt: before,
      completedAt: before,
      landingAt: before,
      tags: ["needs-answer"],
    });
    await repos.quests.updateById(landed.id, {
      acceptedAt: before,
      completedAt: before,
    });
    const branches = [
      `q/${waiting.shortId}`,
      `q/${held.shortId}`,
      `q/${landed.shortId}`,
      `q/${todo.shortId}`,
      "feature/x",
    ];

    // The landing run that left the held branch out.
    const ended = await rows.jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "succeeded",
      prompt: "land",
      input: {
        agent: "claude",
        timeoutSeconds: 1800,
        source: { mode: "write", branch: "lore/land" },
      },
      queuedAt: "2026-12-20T10:05:00.000Z",
    });
    expect(await lander.branchStates(project.id, branches)).toEqual([
      { branch: `q/${waiting.shortId}`, state: "waiting" },
      { branch: `q/${held.shortId}`, state: "failed", jobId: ended.id },
      { branch: `q/${landed.shortId}`, state: "landed" },
      { branch: `q/${todo.shortId}`, state: "unknown" },
      { branch: "feature/x", state: "unknown" },
    ]);

    // A landing run started after it entered landing: it is verifying.
    const running = await rows.jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "running",
      prompt: "land",
      input: {
        agent: "claude",
        timeoutSeconds: 1800,
        source: { mode: "write", branch: "lore/land" },
      },
      queuedAt: "2026-12-20T10:10:00.000Z",
      startedAt: "2026-12-20T10:10:05.000Z",
    });
    const [verifying] = await lander.branchStates(project.id, [
      `q/${waiting.shortId}`,
    ]);
    expect(verifying).toEqual({
      branch: `q/${waiting.shortId}`,
      state: "verifying",
      jobId: running.id,
    });

    // A branch that entered landing after the run started waits for the next.
    await repos.quests.updateById(waiting.id, {
      landingAt: "2026-12-20T10:20:00.000Z",
    });
    expect(
      await lander.branchStates(project.id, [`q/${waiting.shortId}`]),
    ).toEqual([{ branch: `q/${waiting.shortId}`, state: "waiting" }]);
  });

  it("tells a run's b/<job> branch's state from the quests that recorded it (#Q5831)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const lander = alepha.inject(Lander);
    const create = (title: string) =>
      quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
          },
        },
        { user: owner },
      );
    const at = "2026-12-20T10:00:00.000Z";
    const done = { acceptedAt: at, completedAt: at };
    const branch = "b/28ae8ade";
    const first = await create("First");
    const second = await create("Second");
    await repos.quests.updateById(first.id, { ...done, branch });
    await repos.quests.updateById(second.id, {
      ...done,
      branch,
      landingAt: at,
    });
    // A branch nobody recorded, and one a quest still works on.
    const working = await create("Working");
    await repos.quests.updateById(working.id, {
      acceptedAt: at,
      branch: "b/0badc0de",
    });
    expect(
      await lander.branchStates(project.id, [
        branch,
        "b/0badc0de",
        "b/12345678",
      ]),
    ).toEqual([
      { branch, state: "waiting" },
      { branch: "b/0badc0de", state: "unknown" },
      { branch: "b/12345678", state: "unknown" },
    ]);

    // Its one landing quest is held: the branch is.
    await repos.quests.updateById(second.id, { tags: ["needs-answer"] });
    const [held] = await lander.branchStates(project.id, [branch]);
    expect(held.state).toBe("failed");

    // Every quest of it landed; one the run handed back open keeps the
    // branch recorded, and does not hide that.
    await repos.quests.updateById(second.id, { landingAt: null, tags: [] });
    const handedBack = await create("Handed back");
    await repos.quests.updateById(handedBack.id, { branch });
    expect(await lander.branchStates(project.id, [branch])).toEqual([
      { branch, state: "landed" },
    ]);
  });
});
