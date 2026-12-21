import {
  CommitReferenceRegistry,
  GitBranchRegistry,
  JobKeyService,
  Lander,
  type QuestFlowBranchPlanState,
} from "@lore/core/api";
import {
  formatReference,
  type Project,
  type QuestFlowBranchTarget,
  questFlowBranchOf,
} from "@lore/core/schemas";
import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  SqlExpressionProvider,
  type SqlLike,
  sql,
} from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { EpicWorkflowService } from "./EpicWorkflowService.ts";

/**
 * The `landing` status (#Q5099, epic #E211) in Quest Flow (#E246): a
 * completed quest or epic whose branch is not on the default branch yet.
 *
 * - **On complete** ({@link landsOnComplete}): `completeQuest` sets
 *   `landingAt` beside `completedAt` when the quest's branch (`e/<n>` for an
 *   epic's quest, `q/<id>` for a loose one) has commits the default branch
 *   lacks, or when a commit recorded on the quest is off it (#Q5793).
 * - **Landing**: the Lander's `land` job stacks the branches
 *   {@link discoverLandingBranches} lists on `lore/land` and fast-forwards
 *   the default branch.
 * - **On landed** ({@link onCommitsLanded}): commits naming `#Q<n>` reach
 *   the default branch, which clears `landingAt` on those quests and
 *   completes their epics once none of their quests is landing.
 * - **Mark landed** ({@link markLanded}): a member clears `landing` by hand.
 *   Refused to job keys, so no agent goes round the landing job.
 */
export class QuestLandingService {
  /**
   * The client the discussion lines name.
   */
  public static readonly CLIENT = "lore-landing";

  /**
   * The landing job's fixed branch (#Q5100), core's.
   */
  public static readonly LANDING_BRANCH = Lander.LANDING_BRANCH;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly lander = $inject(Lander);
  protected readonly commitRefs = $inject(CommitReferenceRegistry);
  protected readonly gitBranches = $inject(GitBranchRegistry);
  protected readonly workflow = $inject(EpicWorkflowService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.lander.registerQuestFlowBranchDiscoverer(async (projectId) =>
        (await this.discoverLandingBranches(projectId)).map((it) => ({
          kind: it.kind,
          number: it.kind === "epic" ? it.number : it.shortId,
          branch: it.branch,
          title: it.title,
        })),
      );
      this.lander.registerQuestFlowBranchStates((projectId, targets) =>
        this.branchStates(projectId, targets),
      );
      this.commitRefs.registerLanding(async (landing) => {
        await this.onCommitsLanded(landing.projectId, landing.numbers).catch(
          (error) =>
            this.log.warn(
              "Landing not updated from landed default-branch commits",
              {
                projectId: landing.projectId,
                error,
              },
            ),
        );
      });
    },
  });

  /**
   * Arms the Lander wait for Quest Flow branches on Lore Git (#E243, #Q5740).
   */
  async armQuestFlow(projectId: number): Promise<void> {
    await this.lander
      .arm(projectId)
      .catch((error) =>
        this.log.warn("Quest Flow lander not armed", { projectId, error }),
      );
  }

  /**
   * Discover all Quest Flow branches (`e/<n>` for landing epics, `q/<id>` for
   * landing loose quests) ready to be stacked onto `lore/land` (#E241, #Q5714).
   * A branch a landing run left out waits on its fix (#Q5102, #E246): a quest
   * tagged needs-answer, or an epic one of whose landing quests is, is not
   * listed until the fix removes the tag.
   */
  async discoverLandingBranches(projectId: number): Promise<
    Array<
      | {
          kind: "epic";
          id: number;
          number: number;
          branch: string;
          title: string;
        }
      | {
          kind: "quest";
          id: number;
          shortId: number;
          branch: string;
          title: string;
        }
    >
  > {
    const [landingEpics, landingQuests] = await Promise.all([
      this.epics.findMany({
        where: { projectId: { eq: projectId }, status: { eq: "landing" } },
        orderBy: [{ column: "number", direction: "asc" }],
        limit: 200,
      }),
      this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          epicId: { isNull: true },
          landingAt: { isNotNull: true },
        },
        orderBy: [{ column: "shortId", direction: "asc" }],
        limit: 200,
      }),
    ]);
    const epicIds = landingEpics.map((it) => it.id);
    const waiting = epicIds.length
      ? await this.quests.findMany({
          where: {
            epicId: { inArray: epicIds },
            landingAt: { isNotNull: true },
          },
          limit: 2000,
        })
      : [];
    const held = new Set(
      waiting
        .filter((it) => (it.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG))
        .map((it) => it.epicId),
    );
    return [
      ...landingEpics
        .filter((epic) => !held.has(epic.id))
        .map((epic) => ({
          kind: "epic" as const,
          id: epic.id,
          number: epic.number,
          branch: questFlowBranchOf({ kind: "epic", number: epic.number }),
          title: epic.title,
        })),
      ...landingQuests
        .filter((quest) => !(quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG))
        .map((quest) => ({
          kind: "quest" as const,
          id: quest.id,
          shortId: quest.shortId,
          branch: questFlowBranchOf({ kind: "quest", shortId: quest.shortId }),
          title: quest.title,
        })),
    ];
  }

  /**
   * What each Quest Flow branch's loose quest or epic says of its landing
   * (#Q5792), keyed by branch: `landing` since `landingAt`, `held` when a
   * landing run left it out (a quest tagged needs-answer, or an epic one of
   * whose landing quests is), `landed` once it completed with nothing left
   * to land, `other` otherwise.
   */
  async branchStates(
    projectId: number,
    targets: ReadonlyArray<QuestFlowBranchTarget>,
  ): Promise<Map<string, QuestFlowBranchPlanState>> {
    const shortIds = targets
      .filter((it) => it.kind === "quest")
      .map((it) => it.number);
    const numbers = targets
      .filter((it) => it.kind === "epic")
      .map((it) => it.number);
    const [looseQuests, landingEpics] = await Promise.all([
      shortIds.length
        ? this.quests.findMany({
            where: {
              projectId: { eq: projectId },
              shortId: { inArray: shortIds },
              epicId: { isNull: true },
            },
            limit: shortIds.length,
          })
        : [],
      numbers.length
        ? this.epics.findMany({
            where: {
              projectId: { eq: projectId },
              number: { inArray: numbers },
            },
            limit: numbers.length,
          })
        : [],
    ]);
    const heldEpics = new Set<number>();
    const landingIds = landingEpics
      .filter((it) => it.status === "landing")
      .map((it) => it.id);
    if (landingIds.length) {
      const waiting = await this.quests.findMany({
        where: {
          epicId: { inArray: landingIds },
          landingAt: { isNotNull: true },
        },
        limit: 2000,
      });
      for (const quest of waiting) {
        if ((quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG)) {
          heldEpics.add(quest.epicId!);
        }
      }
    }
    const out = new Map<string, QuestFlowBranchPlanState>();
    for (const quest of looseQuests) {
      const branch = questFlowBranchOf({
        kind: "quest",
        shortId: quest.shortId,
      });
      out.set(
        branch,
        quest.landingAt
          ? (quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG)
            ? { state: "held" }
            : { state: "landing", since: quest.landingAt }
          : quest.completedAt
            ? { state: "landed" }
            : { state: "other" },
      );
    }
    for (const epic of landingEpics) {
      const branch = questFlowBranchOf({ kind: "epic", number: epic.number });
      out.set(
        branch,
        epic.status === "landing"
          ? heldEpics.has(epic.id)
            ? { state: "held" }
            : { state: "landing" }
          : epic.status === "completed"
            ? { state: "landed" }
            : { state: "other" },
      );
    }
    return out;
  }

  /**
   * Quest Flow merge hook (#E241, #Q5714): when commits naming `#Q<n>` reach
   * the default branch (e.g. Lander fast-forwarding `lore/land` -> `main`),
   * clear `landingAt` on those quests and complete their epics once cleared.
   */
  async onCommitsLanded(
    projectId: number,
    numbers: number[],
  ): Promise<number[]> {
    if (numbers.length === 0) return [];
    const landing = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        shortId: { inArray: numbers },
        landingAt: { isNotNull: true },
      },
      limit: 500,
    });
    if (landing.length === 0) return [];
    const cleared: number[] = [];
    const epicIds = new Set<number>();
    for (const quest of landing) {
      if (await this.land(quest)) {
        cleared.push(quest.id);
        if (quest.epicId) epicIds.add(quest.epicId);
      }
    }
    for (const epicId of epicIds) {
      await this.workflow.landIfCleared(epicId);
    }
    return cleared;
  }

  /**
   * The most recorded commits {@link landsOnComplete} asks the forge about:
   * the newest ones, so a quest with a long commit trail costs a bounded
   * number of compare calls.
   */
  public static readonly COMMITS_CHECKED = 5;

  /**
   * Whether completing this quest now makes it `landing` (#E243, #Q5739):
   * its project has a repository, and either its Quest Flow branch (`e/<n>`
   * for an epic's quest, `q/<id>` for a loose one) has commits the default
   * branch lacks, or a commit recorded on the quest is in the repository
   * and not on the default branch (#Q5793). The second catches work pushed
   * to a branch the Lander never discovers (a `lore/job-*` branch, say):
   * the quest then shows `landing` rather than a `completed` nothing landed.
   * A commit a push to the default branch attached (`source`) is on it
   * already, and is not asked about; nor is one recorded before the quest
   * last landed, since landing stacks with cherry-pick, which leaves the
   * recorded sha off the default branch for good once its copy is on it.
   */
  async landsOnComplete(
    quest: Pick<Quest, "shortId" | "projectId"> & {
      commits?: Quest["commits"];
      history?: Quest["history"];
    },
    epic?: Pick<Epic, "number"> | null,
    project?: Pick<Project, "repositoryProvider" | "repositoryUrl"> | null,
  ): Promise<boolean> {
    // No repository, no branch to land.
    if (project && !project.repositoryProvider && !project.repositoryUrl) {
      return false;
    }
    const branch = epic
      ? questFlowBranchOf({ kind: "epic", number: epic.number })
      : questFlowBranchOf({ kind: "quest", shortId: quest.shortId });
    if (await this.gitBranches.hasUnmergedBranch(quest.projectId, branch)) {
      return true;
    }
    const landedAt = [
      ...(quest.commits ?? []).filter((it) => it.source).map((it) => it.at),
      ...(quest.history ?? [])
        .filter((it) => it.action === "landed")
        .map((it) => it.at),
    ].reduce((latest, at) => (at > latest ? at : latest), "");
    const recorded = (quest.commits ?? [])
      .filter((it) => !it.source && it.at > landedAt)
      .slice(-QuestLandingService.COMMITS_CHECKED);
    for (const commit of recorded) {
      if (
        await this.gitBranches.hasUnmergedCommit(quest.projectId, commit.sha)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * One quest leaves `landing` for `completed`, once: the write is
   * conditioned on `landingAt` still being set.
   */
  protected async land(quest: Quest, by?: string): Promise<boolean> {
    const now = this.dateTime.nowISOString();
    const actor = by ?? quest.completedBy ?? quest.acceptedBy;
    let history: SqlLike = sql`history`;
    if (actor) {
      history = this.sqlx.jsonArrayAppend(history, {
        at: now,
        by: actor,
        action: "landed",
      });
    }
    const ids = await this.quests.updateMany(
      { id: { eq: quest.id }, landingAt: { isNotNull: true } },
      { landingAt: null, history } as never,
    );
    return ids.length > 0;
  }

  // ---- Mark landed ------------------------------------------------------

  /**
   * Mark landed (review 27): a member clears `landing` by hand, when the
   * work shipped another way or its branch was dropped and the work kept. A
   * quest: its `landingAt`. An epic: every landing quest of it, then the
   * epic completes. The branch is left alone. Refused to job keys, a chat
   * agent's included.
   */
  async markLanded(
    target: { quest: Quest } | { epic: Epic },
    user: UserAccountToken,
  ): Promise<{ quests: number[]; epicCompleted: boolean }> {
    await this.refuseJobKey(user);
    if ("quest" in target) {
      const { quest } = target;
      if (!quest.completedAt || !quest.landingAt) {
        throw new BadRequestError(
          `Quest ${formatReference("quest", quest.shortId)} is not landing: only a completed quest whose branch has not landed yet is marked landed.`,
        );
      }
      await this.land(quest, user.id);
      const epicCompleted = quest.epicId
        ? await this.workflow.landIfCleared(quest.epicId, user)
        : false;
      return { quests: [quest.shortId], epicCompleted };
    }
    const { epic } = target;
    if (epic.status !== "landing") {
      throw new BadRequestError(
        `Epic ${formatReference("epic", epic.number)} is ${epic.status.replace("_", " ")}, not landing.`,
      );
    }
    const landing = await this.quests.findMany({
      where: { epicId: { eq: epic.id }, landingAt: { isNotNull: true } },
      limit: 1000,
    });
    const done: number[] = [];
    for (const quest of landing) {
      if (await this.land(quest, user.id)) done.push(quest.shortId);
    }
    const epicCompleted = await this.workflow.landIfCleared(epic.id, user);
    return { quests: done, epicCompleted };
  }

  protected async refuseJobKey(user: UserAccountToken): Promise<void> {
    const keys = this.alepha.inject(JobKeyService);
    const key =
      (await keys.scopeOf(user).catch(() => undefined)) ??
      (await keys.current().catch(() => undefined));
    if (!key) return;
    throw new ForbiddenError(
      "An agent job cannot mark work landed: the landing job lands it, or a member marks it",
    );
  }
}
