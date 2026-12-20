import {
  CommentService,
  CommitReferenceRegistry,
  GitBranchRegistry,
  JobKeyService,
  JobPullRequestLander,
  type LandingBatchEnd,
  LandingBatchService,
  type PullRequestChange,
  PullRequestStateService,
} from "@lore/core/api";
import {
  formatReference,
  type Project,
  pullRequests,
  type PullRequestRow,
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
import type { PullRequest } from "../schemas/pullRequestSchema.ts";
import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { EpicWorkflowService } from "./EpicWorkflowService.ts";
import { PlanCommentSubjects } from "./PlanCommentSubjects.ts";

/**
 * What a quest needs to say which pull requests it carries.
 */
type Carrier = Pick<Quest, "id" | "shortId" | "projectId" | "epicId"> & {
  pullRequests?: PullRequest[] | null;
};

/**
 * The `landing` status (#Q5099, epic #E211): a completed quest or epic whose
 * pull request is still open. It replaced the derived "Awaiting merge" flag
 * (#Q4691) with a stored marker, `quests.landingAt`, and an epic status,
 * because the server now closes the loop itself.
 *
 * - **Carries.** A quest carries its own pull requests when it records any,
 *   else its epic's; an epic carries its own. "Open" is open or draft:
 *   `work-epic` keeps its pull request a draft until its last quest.
 * - **On complete** ({@link landsOnComplete}): `completeQuest` sets
 *   `landingAt` beside `completedAt` when the quest carries an open pull
 *   request, a job's or a person's (review 25).
 * - **On merge**, the transition to `merged` of any pull request row, the
 *   lander's silent refresh included: `landingAt` is cleared on the quests
 *   it carries once no other open pull request they carry remains, and
 *   their epics complete once none of their quests is landing. A landing
 *   pull request (`lore/land`) does so for the quests of every source its
 *   batch landed, ends the batch `merged`, then comments on, closes and
 *   deletes the branch of each landed source through the App.
 * - **Closed unmerged**: a job's (`lore/*`) pull request reopens its landing
 *   quests, to `todo` with their assignee kept, unless an OPEN batch holds
 *   it; a person's only clears `landingAt`; a landing pull request ends its
 *   batch `closed` and reopens nothing.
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
  public static readonly LANDING_BRANCH = JobPullRequestLander.LANDING_BRANCH;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly states = $inject(PullRequestStateService);
  protected readonly batches = $inject(LandingBatchService);
  protected readonly lander = $inject(JobPullRequestLander);
  protected readonly comments = $inject(CommentService);
  protected readonly commitRefs = $inject(CommitReferenceRegistry);
  protected readonly gitBranches = $inject(GitBranchRegistry);
  protected readonly workflow = $inject(EpicWorkflowService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly pullRequestRows = $repository(pullRequests);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.batches.registerCarriers((projectId, urls) =>
        this.carriersOf(projectId, urls),
      );
      this.lander.registerQuestFlowBranchDiscoverer(async (projectId) =>
        (await this.discoverLandingBranches(projectId)).map((it) => ({
          kind: it.kind,
          number: it.kind === "epic" ? it.number : it.shortId,
          branch: it.branch,
          title: it.title,
        })),
      );
      this.batches.onEnd((end) => this.onBatchEnd(end));
      this.states.onPullRequest(async (change) => {
        await this.onChange(change).catch((error) =>
          this.log.warn("Landing not updated from a pull request change", {
            projectId: change.connection.projectId,
            number: change.row.number,
            error,
          }),
        );
      });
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
    return [
      ...landingEpics.map((epic) => ({
        kind: "epic" as const,
        id: epic.id,
        number: epic.number,
        branch: questFlowBranchOf({ kind: "epic", number: epic.number }),
        title: epic.title,
      })),
      ...landingQuests.map((quest) => ({
        kind: "quest" as const,
        id: quest.id,
        shortId: quest.shortId,
        branch: questFlowBranchOf({ kind: "quest", shortId: quest.shortId }),
        title: quest.title,
      })),
    ];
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

  // ---- carrying ---------------------------------------------------------

  /**
   * The pull request URLs a quest carries: its own, else its epic's.
   */
  urlsOf(quest: Carrier, epicUrls?: string[]): string[] {
    return quest.pullRequests?.length
      ? quest.pullRequests.map((it) => it.url)
      : (epicUrls ?? []);
  }

  /**
   * Whether completing this quest now makes it `landing`: it carries an open
   * or draft pull request, OR on a Lore Git repository its canonical Quest Flow
   * branch (`e/<n>` for epic quests, `q/<id>` for loose quests) exists and has
   * commits ahead of the default branch (#E243, #Q5739).
   */
  async landsOnComplete(
    quest: Carrier,
    epic?: Pick<Epic, "number" | "pullRequests"> | null,
    project?: Pick<Project, "repositoryProvider" | "repositoryUrl"> | null,
  ): Promise<boolean> {
    const urls = this.urlsOf(
      quest,
      (epic?.pullRequests ?? []).map((it) => it.url),
    );
    if (urls.length > 0) {
      if ((await this.states.openOf(quest.projectId, urls)).size > 0) {
        return true;
      }
    }
    // No repository, no branch to land.
    if (project && !project.repositoryProvider && !project.repositoryUrl) {
      return false;
    }
    const branch = epic
      ? questFlowBranchOf({ kind: "epic", number: epic.number })
      : questFlowBranchOf({ kind: "quest", shortId: quest.shortId });
    return this.gitBranches.hasUnmergedBranch(quest.projectId, branch);
  }

  /**
   * The project's landing quests carrying one of these URLs. Landing quests
   * are few by nature (the work of the last batch or two), so they are read
   * whole and matched here.
   */
  async landingCarrying(projectId: number, urls: string[]): Promise<Quest[]> {
    const wanted = new Set(urls);
    const landing = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        landingAt: { isNotNull: true },
      },
      limit: 1000,
    });
    if (landing.length === 0) return [];
    const epicUrls = await this.epicUrls(landing);
    return landing.filter((quest) =>
      this.urlsOf(quest, epicUrls.get(quest.epicId ?? -1)).some((url) =>
        wanted.has(url),
      ),
    );
  }

  protected async epicUrls(
    rows: ReadonlyArray<Pick<Quest, "epicId">>,
  ): Promise<Map<number, string[]>> {
    const ids = [
      ...new Set(rows.flatMap((it) => (it.epicId ? [it.epicId] : []))),
    ];
    if (ids.length === 0) return new Map();
    const found = await this.epics.findMany({
      where: { id: { inArray: ids } },
    });
    return new Map(
      found.map((it) => [it.id, (it.pullRequests ?? []).map((pr) => pr.url)]),
    );
  }

  /**
   * The quests and epics each pull request URL carries, for a batch's
   * sources (#Q5101): the quests that record it among those not done (open,
   * or landing), and the epics that record it among those not done.
   */
  async carriersOf(
    projectId: number,
    urls: string[],
  ): Promise<Map<string, { questIds: number[]; epicIds: number[] }>> {
    const wanted = new Set(urls);
    const out = new Map<string, { questIds: number[]; epicIds: number[] }>();
    const entry = (url: string) => {
      const found = out.get(url) ?? { questIds: [], epicIds: [] };
      out.set(url, found);
      return found;
    };
    const epicRows = await this.epics.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: ["ready", "in_progress", "landing"] },
      },
      limit: 500,
    });
    for (const epic of epicRows) {
      for (const pr of epic.pullRequests ?? []) {
        if (wanted.has(pr.url)) entry(pr.url).epicIds.push(epic.id);
      }
    }
    const questRows = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        or: [
          { completedAt: { isNull: true }, shelvedAt: { isNull: true } },
          { landingAt: { isNotNull: true } },
        ],
      },
      limit: 2000,
    });
    for (const quest of questRows) {
      for (const pr of quest.pullRequests ?? []) {
        if (wanted.has(pr.url)) entry(pr.url).questIds.push(quest.id);
      }
    }
    return out;
  }

  /**
   * A batch the lander gave up on (#Q5101): each source's quests get one
   * comment saying what failed and where, and the `needs-answer` tag.
   */
  protected async onBatchEnd(end: LandingBatchEnd): Promise<void> {
    if (!end.flagQuests) return;
    const ids = [
      ...new Set(
        end.sources
          // A source the run skipped was flagged by the run itself.
          .filter((it) => it.outcome !== "skipped")
          .flatMap((it) => it.questIds ?? []),
      ),
    ];
    const epicIds = [...new Set(end.sources.flatMap((it) => it.epicIds ?? []))];
    const rows = [
      ...(ids.length
        ? await this.quests.findMany({ where: { id: { inArray: ids } } })
        : []),
      ...(epicIds.length
        ? await this.quests.findMany({
            where: {
              epicId: { inArray: epicIds },
              landingAt: { isNotNull: true },
            },
            limit: 1000,
          })
        : []),
    ];
    const seen = new Set<number>();
    const body = `Lore could not land this work: ${end.batch.reason ?? "its landing pull request never became mergeable"} The pull request stays open; Lore takes it again once its branch moves, or when a member asks Land the PR on it.`;
    for (const quest of rows) {
      if (seen.has(quest.id)) continue;
      seen.add(quest.id);
      if (!quest.tags.includes(QUEST_NEEDS_ANSWER_TAG)) {
        await this.quests.updateById(quest.id, {
          tags: [...quest.tags, QUEST_NEEDS_ANSWER_TAG],
        });
      }
      const author = quest.completedBy ?? quest.acceptedBy ?? quest.createdBy;
      if (!author) continue;
      await this.comments
        .add({
          type: PlanCommentSubjects.QUEST,
          projectId: quest.projectId,
          subjectId: quest.id,
          authorId: author,
          body,
          source: { kind: "mcp", client: QuestLandingService.CLIENT },
        })
        .catch((error) =>
          this.log.warn("Quest of an abandoned batch not commented on", {
            questId: quest.id,
            error,
          }),
        );
    }
  }

  // ---- the merge hook ---------------------------------------------------

  /**
   * A pull request row changed: acts on the transition to `merged` or
   * `closed` only, whatever told Lore (a delivery, or the lander's silent
   * refresh, which may be the only place a missed delivery's merge shows).
   */
  async onChange(change: PullRequestChange): Promise<void> {
    const { row, before } = change;
    if (before?.state === row.state) return;
    if (row.state === "merged") await this.merged(row);
    else if (row.state === "closed") await this.closed(row);
  }

  protected async merged(row: PullRequestRow): Promise<void> {
    const projectId = row.projectId;
    if (row.headRef === QuestLandingService.LANDING_BRANCH) {
      const batch = await this.batches.openOf(projectId);
      if (batch && (await this.isLandingOf(batch, row))) {
        await this.landBatch(batch.id, row);
        return;
      }
    }
    await this.clear(
      await this.landingCarrying(projectId, [row.url]),
      new Set([row.url]),
    );
  }

  /**
   * Whether `row` is the open batch's landing pull request: the one the
   * batch recorded, or a `lore/land` row created at or after `batch.createdAt`
   * and owned by no other batch while it has recorded none yet. A stale
   * `lore/land` pull request of an earlier batch must not bind to or end a
   * newly opened one.
   */
  protected async isLandingOf(
    batch: {
      id: string;
      createdAt?: string | null;
      landingPullRequestId?: string | null;
    },
    row: PullRequestRow,
  ): Promise<boolean> {
    if (batch.landingPullRequestId) {
      return batch.landingPullRequestId === row.id;
    }
    if (batch.createdAt && row.createdAt && row.createdAt < batch.createdAt) {
      return false;
    }
    const owner = await this.batches.ofLandingPullRequest(row.id);
    return !owner || owner.id === batch.id;
  }

  /**
   * A landing pull request merged: its batch's landed sources' quests are
   * cleared, the batch ends `merged`, then each landed source is commented
   * on, closed and its branch deleted. Quests first, so the close of a
   * source never reopens them.
   */
  protected async landBatch(
    batchId: string,
    landingRow: PullRequestRow,
  ): Promise<void> {
    const found = await this.batches.get(batchId);
    if (!found) return;
    if (!found.batch.landingPullRequestId) {
      await this.batches.setLandingPullRequest(batchId, landingRow.id);
    }
    const projectId = landingRow.projectId;
    const landed = found.sources.filter((it) => it.outcome !== "skipped");
    const rows = landed.length
      ? await this.pullRequestRows.findMany({
          where: { id: { inArray: landed.map((it) => it.pullRequestId) } },
        })
      : [];
    const urls = [landingRow.url, ...rows.map((it) => it.url)];
    // The quests the sources carried when taken, and those that carry them
    // or the landing pull request now.
    const carrying = await this.landingCarrying(projectId, urls);
    // Filtered before the guard: a recorded quest usually carries its source
    // already, and `inArray: []` throws, which left the batch open for good.
    const recorded = landed
      .flatMap((it) => it.questIds ?? [])
      .filter((id) => !carrying.some((q) => q.id === id));
    const extra = recorded.length
      ? await this.quests.findMany({
          where: {
            id: { inArray: recorded },
            landingAt: { isNotNull: true },
          },
        })
      : [];
    await this.clear([...carrying, ...extra], new Set(urls));
    const ended = await this.batches.end(batchId, "merged");
    if (!ended) return;
    // The hourly reconcile closes a source left open here (#Q5338).
    for (const row of rows) {
      await this.lander.closeLandedSource(projectId, row, landingRow);
    }
  }

  protected async closed(row: PullRequestRow): Promise<void> {
    const projectId = row.projectId;
    if (row.headRef === QuestLandingService.LANDING_BRANCH) {
      // A landing pull request closed unmerged: its sources are still open,
      // nothing reopens.
      const batch = await this.batches.openOf(projectId);
      if (batch && (await this.isLandingOf(batch, row))) {
        if (!batch.landingPullRequestId) {
          await this.batches.setLandingPullRequest(batch.id, row.id);
        }
        await this.batches.end(
          batch.id,
          "closed",
          `Landing pull request #${row.number} was closed unmerged`,
        );
      }
      return;
    }
    const carrying = await this.landingCarrying(projectId, [row.url]);
    if (carrying.length === 0) return;
    const isJobs =
      row.headRef.startsWith("lore/") && !row.headRef.includes(":");
    if (!isJobs) {
      // A person's pull request: the flag simply stops, as Awaiting merge
      // did (review 25).
      await this.clear(carrying, new Set([row.url]));
      return;
    }
    // Held by an open batch: the landing job, or the merge hook closing a
    // landed source, closed it. Not a reason to reopen anything.
    if (await this.batches.holding(row.id)) return;
    for (const quest of carrying) await this.reopen(quest, row);
  }

  /**
   * Clears `landingAt` on each quest once no open pull request it carries
   * remains outside `ignore`, then completes the epics left with nothing
   * landing. Batches `openOf` per project and `updateMany` per distinct actor
   * so landing >10 quests stays bounded (#Q5364).
   */
  async clear(rows: Quest[], ignore: Set<string>): Promise<number[]> {
    if (rows.length === 0) return [];
    const epicUrls = await this.epicUrls(rows);

    const othersByQuest = new Map<number, string[]>();
    const urlsByProject = new Map<number, Set<string>>();
    for (const quest of rows) {
      const others = this.urlsOf(
        quest,
        epicUrls.get(quest.epicId ?? -1),
      ).filter((url) => !ignore.has(url));
      othersByQuest.set(quest.id, others);
      if (others.length > 0) {
        let set = urlsByProject.get(quest.projectId);
        if (!set) {
          set = new Set();
          urlsByProject.set(quest.projectId, set);
        }
        for (const url of others) set.add(url);
      }
    }

    const openUrlsByProject = new Map<number, Set<string>>();
    for (const [projectId, urls] of urlsByProject) {
      openUrlsByProject.set(
        projectId,
        await this.states.openOf(projectId, [...urls]),
      );
    }

    const byActor = new Map<string, Quest[]>();
    for (const quest of rows) {
      const others = othersByQuest.get(quest.id) ?? [];
      if (others.length > 0) {
        const openUrls = openUrlsByProject.get(quest.projectId);
        if (others.some((url) => openUrls?.has(url))) {
          continue;
        }
      }
      const actor = quest.completedBy ?? quest.acceptedBy ?? "";
      const list = byActor.get(actor) ?? [];
      list.push(quest);
      byActor.set(actor, list);
    }

    const now = this.dateTime.nowISOString();
    const cleared: number[] = [];
    const epicIds = new Set<number>();
    for (const [actor, group] of byActor) {
      let history: SqlLike = sql`history`;
      if (actor) {
        history = this.sqlx.jsonArrayAppend(history, {
          at: now,
          by: actor,
          action: "landed",
        });
      }
      const groupIds = [...new Set(group.map((it) => it.id))];
      const updated = await this.quests.updateMany(
        { id: { inArray: groupIds }, landingAt: { isNotNull: true } },
        { landingAt: null, history } as never,
      );
      const updatedSet = new Set(updated);
      for (const quest of group) {
        if (updatedSet.delete(quest.id)) {
          cleared.push(quest.id);
          if (quest.epicId) epicIds.add(quest.epicId);
        }
      }
    }

    for (const epicId of epicIds) await this.workflow.landIfCleared(epicId);
    return cleared;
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

  /**
   * A job's pull request closed unmerged, held by no open batch: its
   * landing quest goes back to `todo`, its assignee kept, with a line in its
   * discussion, and its landing epic back to `in_progress`.
   */
  protected async reopen(quest: Quest, row: PullRequestRow): Promise<void> {
    const now = this.dateTime.nowISOString();
    const actor = quest.completedBy ?? quest.acceptedBy;
    let history: SqlLike = sql`history`;
    if (actor) {
      history = this.sqlx.jsonArrayAppend(history, {
        at: now,
        by: actor,
        action: "reopened",
      });
    }
    const ids = await this.quests.updateMany(
      {
        id: { eq: quest.id },
        landingAt: { isNotNull: true },
        completedAt: { isNotNull: true },
      },
      {
        landingAt: null,
        completedAt: null,
        completedBy: null,
        acceptedAt: null,
        agentJobId: null,
        agentName: null,
        history,
      } as never,
    );
    if (ids.length === 0) return;
    if (actor) {
      await this.comments
        .add({
          type: PlanCommentSubjects.QUEST,
          projectId: quest.projectId,
          subjectId: quest.id,
          authorId: actor,
          body: `Pull request #${row.number} (${row.url}) was closed without merging: the quest is back in To do, its work not on main.`,
          source: { kind: "mcp", client: QuestLandingService.CLIENT },
        })
        .catch((error) =>
          this.log.warn("Reopened quest not commented on", {
            questId: quest.id,
            error,
          }),
        );
    }
    if (quest.epicId) await this.workflow.reopenLanding(quest.epicId);
  }

  // ---- Mark landed ------------------------------------------------------

  /**
   * Mark landed (review 27): a member clears `landing` by hand, when the
   * work shipped another way or the pull request was dropped and the work
   * kept. A quest: its `landingAt`. An epic: every landing quest of it,
   * then the epic completes. The pull request is left alone. Refused to job
   * keys, a chat agent's included.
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
          `Quest ${formatReference("quest", quest.shortId)} is not landing: only a completed quest whose pull request is still open is marked landed.`,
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
