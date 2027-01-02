import {
  CommitReferenceRegistry,
  type GitAnswers,
  GitBranchRegistry,
  JobKeyService,
  Lander,
  type GitUnmergedCommit,
  type LandingRun,
  type QuestFlowBranchPlanState,
  type QuestFlowDiscoverOptions,
  type QuestFlowLandingBranch,
} from "@lore/core/api";
import {
  formatReference,
  parseQuestFlowBranch,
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
import {
  QuestHistoryEntries,
  type QuestHistoryEntry,
} from "./QuestHistoryEntries.ts";
import { QuestStatusEvents } from "./QuestStatusEvents.ts";

/**
 * The `landing` status (#Q5099, epic #E211) in Quest Flow (#E246): a
 * completed quest or epic whose branch is not on the default branch yet.
 *
 * - **On complete** ({@link landsOnComplete}): `completeQuest` sets
 *   `landingAt` beside `completedAt` when the quest's branch (the one a job
 *   recorded on it, #Q5815, else `e/<n>` for an epic's quest, `q/<id>` for
 *   a loose one) has commits the default branch lacks, one of them this
 *   quest's when the branch is a shared one, a run's `b/<job>` (#Q6062) or
 *   an epic's `e/<n>` (#Q6193), or when a commit recorded on the quest is
 *   off it (#Q5793).
 * - **Landing**: the Lander's `land` job stacks the branches
 *   {@link discoverLandingBranches} lists on `lore/land` and fast-forwards
 *   the default branch.
 * - **On landed** ({@link onCommitsLanded}): commits naming `#Q<n>` reach
 *   the default branch, which clears `landingAt` on the quests they carry
 *   and completes their epics once none of their quests is landing. A quest
 *   they only mention stays `landing` while its own work is off the default
 *   branch (#Q6468).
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
  protected readonly statusEvents = $inject(QuestStatusEvents);
  protected readonly entries = $inject(QuestHistoryEntries);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.lander.registerQuestFlowBranchDiscoverer((projectId, options) =>
        this.discoverLandingBranches(projectId, options),
      );
      this.lander.registerQuestFlowBranchStates((projectId, targets) =>
        this.branchStates(projectId, targets),
      );
      this.commitRefs.registerLanding(async (landing) => {
        await this.onCommitsLanded(landing.projectId, landing.numbers, {
          ...(landing.jobId ? { by: { jobId: landing.jobId } } : {}),
          ...(landing.commits ? { commits: landing.commits } : {}),
        }).catch((error) =>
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
   * Discover the branches ready to be stacked onto `lore/land` (#E241,
   * #Q5714), grouped by the branch each landing quest recorded (#Q5815):
   * `quest.branch`, set when a job accepted it, or else its Quest Flow name
   * (its epic's `e/<n>`, its own `q/<id>`). A quest with neither on the
   * remote is landed from its recorded commits (#Q5793, the land prompt).
   *
   * An epic's quests wait for their epic to be `landing`. A quest tagged
   * needs-answer is left out: a landing run dropped it and it waits on its
   * fix (#Q5102, #E246), while the other quests of its branch land without
   * it (#Q5817, #Q6940). A source is not listed while a write job of the
   * project still works on its branch (queued or running): a run pushing one
   * quest after another onto one branch is landed once it ends, never
   * half-way.
   *
   * Epics' branches come first, by epic number, then the others by their
   * first quest; a source's quests are in the order they were completed,
   * the order of their commits.
   *
   * `onRemote` also leaves out a source the remote holds nothing of
   * (#Q6193, {@link isGone}).
   */
  async discoverLandingBranches(
    projectId: number,
    options: QuestFlowDiscoverOptions = {},
  ): Promise<QuestFlowLandingBranch[]> {
    const [landingEpics, landingQuests] = await Promise.all([
      this.epics.findMany({
        where: { projectId: { eq: projectId }, status: { eq: "landing" } },
        orderBy: [{ column: "number", direction: "asc" }],
        limit: 200,
      }),
      this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          landingAt: { isNotNull: true },
        },
        orderBy: [
          { column: "completedAt", direction: "asc" },
          { column: "shortId", direction: "asc" },
        ],
        limit: 2000,
      }),
    ]);
    if (landingQuests.length === 0) return [];
    const worked = await this.lander.workedBranches(projectId);
    const epicById = new Map(landingEpics.map((it) => [it.id, it]));
    const sources = new Map<string, { quests: Quest[]; epic?: Epic }>();
    for (const quest of landingQuests) {
      const epic =
        quest.epicId == null ? undefined : epicById.get(quest.epicId);
      // An epic's quest lands with its epic, once the epic is landing.
      if (quest.epicId != null && !epic) continue;
      if ((quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG)) continue;
      const branch =
        quest.branch ??
        (epic
          ? questFlowBranchOf({ kind: "epic", number: epic.number })
          : questFlowBranchOf({ kind: "quest", shortId: quest.shortId }));
      const source = sources.get(branch) ?? { quests: [] };
      source.quests.push(quest);
      if (epic && !source.epic) source.epic = epic;
      sources.set(branch, source);
    }
    const gone = new Set<string>();
    if (options.onRemote) {
      for (const [branch, source] of sources) {
        if (worked.has(branch)) continue;
        if (await this.isGone(projectId, branch, source)) gone.add(branch);
      }
    }
    return [...sources.entries()]
      .filter(([branch]) => !worked.has(branch) && !gone.has(branch))
      .sort(
        ([, a], [, b]) =>
          (a.epic ? 0 : 1) - (b.epic ? 0 : 1) ||
          (a.epic?.number ?? 0) - (b.epic?.number ?? 0) ||
          Math.min(...a.quests.map((it) => it.shortId)) -
            Math.min(...b.quests.map((it) => it.shortId)),
      )
      .map(([branch, source]) => ({
        branch,
        quests: source.quests.map((it) => ({
          shortId: it.shortId,
          title: it.title,
        })),
        ...(source.epic
          ? { epic: { number: source.epic.number, title: source.epic.title } }
          : {}),
      }));
  }

  /**
   * What each Quest Flow branch's loose quest or epic says of its landing
   * (#Q5792), keyed by branch: `landing` since `landingAt`, `held` when a
   * landing run left it out (a quest tagged needs-answer, or an epic whose
   * landing quests all are: the others land without it, #Q5817), `landed`
   * once it completed with nothing left to land, `other` otherwise.
   *
   * A run's `b/<job>` branch (#Q5831) is read from the quests that recorded
   * it (#Q5815): `landing` while one of them lands and is not held, since
   * the earliest; `held` when every one still landing is (the landing run
   * drops a held quest's commit and lands the rest, #Q5817); `landed` once
   * one of them completed and none is left to land, an open quest recorded
   * on it having nothing there to land; `other`
   * otherwise, or when no quest recorded it.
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
    const batchBranches = targets
      .filter((it) => it.kind === "batch")
      .map((it) => it.branch);
    const [looseQuests, landingEpics, batchQuests] = await Promise.all([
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
      batchBranches.length
        ? this.quests.findMany({
            where: {
              projectId: { eq: projectId },
              branch: { inArray: batchBranches },
            },
            limit: 2000,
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
      const isHeld = (quest: Quest) =>
        (quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG);
      for (const quest of waiting) {
        if (isHeld(quest)) heldEpics.add(quest.epicId!);
      }
      for (const quest of waiting) {
        if (!isHeld(quest)) heldEpics.delete(quest.epicId!);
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
    for (const branch of batchBranches) {
      const recorded = batchQuests.filter((it) => it.branch === branch);
      const landing = recorded.filter((it) => it.landingAt);
      const moving = landing.filter(
        (it) => !(it.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG),
      );
      const since = moving
        .map((it) => it.landingAt!)
        .sort()
        .at(0);
      out.set(
        branch,
        moving.length
          ? { state: "landing", ...(since ? { since } : {}) }
          : landing.length
            ? { state: "held" }
            : recorded.some((it) => it.completedAt)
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
   *
   * Being named is not having landed (#Q6468). A quest one of the pushed
   * `commits` carries ({@link carriedBy}) landed. Any other, mentioned in a
   * body or named somewhere in a whole history (an artifact push,
   * `lore commits push`), is cleared only when the repository holds nothing
   * of it left to land ({@link stillToLand}).
   *
   * A landing is signed by the Lander only when its job is known (#Q5921):
   * `by` names the job that pushed (Lore Git), or is `running` when the
   * forge does not say and the landing job running now may have. That one
   * signs only the quests that were landing before it started, which are
   * the ones it stacked. Anyone else's push signs nothing.
   */
  async onCommitsLanded(
    projectId: number,
    numbers: number[],
    options: {
      by?: { jobId: string } | "running";
      commits?: ReadonlyArray<{ message: string }>;
    } = {},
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
    const carried = new Set(
      (options.commits ?? []).flatMap((commit) =>
        QuestLandingService.carriedBy(commit.message),
      ),
    );
    const mentioned = landing.filter((it) => !carried.has(it.shortId));
    const epicNumbers = await this.epicNumbersOf(mentioned);
    const run = options.by
      ? await this.lander.landingRun(
          projectId,
          options.by === "running" ? undefined : options.by.jobId,
        )
      : undefined;
    const landed: Array<{ quest: Quest; run?: LandingRun }> = [];
    for (const quest of landing) {
      if (!carried.has(quest.shortId)) {
        const epicNumber = quest.epicId
          ? epicNumbers.get(quest.epicId)
          : undefined;
        if (await this.stillToLand(quest, epicNumber)) continue;
      }
      const known =
        run && (options.by !== "running" || quest.landingAt! <= run.startedAt);
      landed.push({ quest, ...(known ? { run } : {}) });
    }
    const cleared = await this.land(projectId, landed);
    const epicIds = new Set(cleared.flatMap((quest) => quest.epicId ?? []));
    for (const epicId of epicIds) {
      await this.workflow.landIfCleared(epicId);
    }
    return cleared.map((quest) => quest.id);
  }

  protected async epicNumbersOf(
    landing: ReadonlyArray<Pick<Quest, "epicId">>,
  ): Promise<Map<number, number>> {
    const ids = [...new Set(landing.flatMap((it) => it.epicId ?? []))];
    if (ids.length === 0) return new Map();
    const rows = await this.epics.findMany({
      where: { id: { inArray: ids } },
      columns: ["id", "number"],
      limit: ids.length,
    });
    return new Map(rows.map((it) => [it.id, it.number]));
  }

  /**
   * The quests a commit carries, read from its subject (#Q6468): those of
   * the parentheses that end it, `fix: it (#Q12, #E3)`, with a pull request's
   * number after them or not, else the only quest it names when it opens or
   * ends the subject, `#Q12: fix it`. One named anywhere else is a mention: a
   * revert quotes the subject it undoes.
   */
  public static carriedBy(message: string): number[] {
    const subject = (message.split("\n", 1)[0] ?? "").trim();
    const namedIn = (text: string) =>
      [...text.matchAll(QuestLandingService.NAMED)].map((it) => Number(it[1]));
    const carried = new Set<number>();
    let rest = subject;
    while (rest.endsWith(")")) {
      const open = rest.lastIndexOf("(");
      if (open < 0) break;
      const group = rest.slice(open + 1, -1);
      // References alone: `(follow-up of #Q12)` is a mention.
      if (/[^\s,;&]/.test(group.replace(/#[a-z]?\d+/gi, ""))) break;
      for (const number of namedIn(group)) carried.add(number);
      rest = rest.slice(0, open).trimEnd();
    }
    if (carried.size > 0) return [...carried];
    const named = new Set(namedIn(subject));
    const apart = /^\[?#Q\d+\b|(?<![\w#])#Q\d+\.?$/i.test(rest);
    return named.size === 1 && apart ? [...named] : [];
  }

  /**
   * Whether an unmerged commit holds none of the quest's work to land
   * (#Q6468): it names the quest and carries another, which it lands with,
   * or it merges a branch, which a landing never copies.
   */
  protected holdsNoWorkOf(
    quest: Pick<Quest, "shortId">,
    commit: GitUnmergedCommit,
  ): boolean {
    if (/^Merge (remote-tracking )?branch /.test(commit.message)) return true;
    const carried = QuestLandingService.carriedBy(commit.message);
    return (
      carried.length > 0 &&
      !carried.includes(quest.shortId) &&
      [...commit.message.matchAll(QuestLandingService.NAMED)].some(
        (match) => Number(match[1]) === quest.shortId,
      )
    );
  }

  /**
   * Whether a landing quest that was only mentioned still has work to land
   * (#Q6468): a commit of its own on its branch, or recorded on it, that the
   * default branch holds neither as it is nor as a copy
   * ({@link isCopied}). The branch is what the landing run stacks, so the
   * recorded commits are asked about only when no branch holds any of its
   * own. True when the repository does not say.
   */
  protected async stillToLand(
    quest: Quest,
    epicNumber?: number,
  ): Promise<boolean> {
    const { projectId } = quest;
    const named =
      epicNumber === undefined
        ? questFlowBranchOf({ kind: "quest", shortId: quest.shortId })
        : questFlowBranchOf({ kind: "epic", number: epicNumber });
    let landed = false;
    for (const branch of new Set([quest.branch ?? named, named])) {
      const unmerged = await this.gitBranches.hasUnmergedBranch(
        projectId,
        branch,
      );
      if (unmerged === undefined) return true;
      if (!unmerged) continue;
      const commits = await this.gitBranches.unmergedCommits(projectId, branch);
      if (!commits) return true;
      const own = this.ownCommits(quest, branch, commits).filter(
        (commit) => !this.holdsNoWorkOf(quest, commit),
      );
      if (own.length === 0) continue;
      if (!(await this.isCopied(projectId, branch, own))) return true;
      landed = true;
    }
    if (landed) return false;
    for (const { sha } of this.recordedToLand(quest)) {
      const unmerged = await this.gitBranches.hasUnmergedCommit(projectId, sha);
      if (unmerged === undefined) return true;
      if (!unmerged) continue;
      const commits = await this.gitBranches.unmergedCommits(projectId, sha);
      const commit = commits?.find((it) =>
        it.sha.toLowerCase().startsWith(sha.toLowerCase()),
      );
      if (!commit) return true;
      if (this.holdsNoWorkOf(quest, commit)) continue;
      if (!(await this.isCopied(projectId, sha, [commit]))) return true;
    }
    return false;
  }

  /**
   * Whether the default branch holds a copy of each of these commits of
   * `ref`: landing cherry-picks, so the original's sha stays off it. A copy
   * is told by its subject, alone or followed by a pull request's number, or
   * listed in the body of the pull request's squash that took it. Another
   * commit's body may quote a subject to say it was left out.
   */
  protected async isCopied(
    projectId: number,
    ref: string,
    commits: GitUnmergedCommit[],
  ): Promise<boolean> {
    const since = await this.gitBranches.defaultCommitsSince(projectId, ref);
    if (!since) return false;
    const subjects = new Set(
      since.flatMap(({ message }) => {
        const [first = "", ...body] = message
          .split("\n")
          .map((line) => line.trim());
        const title = first.replace(/ \(#\d+\)$/, "");
        if (title === first) return [first];
        const listed = body
          .filter((line) => line.startsWith("* "))
          .map((line) => line.slice(2));
        return [first, title, ...listed];
      }),
    );
    return commits.every((commit) => {
      const subject = (commit.message.split("\n", 1)[0] ?? "").trim();
      return subject !== "" && subjects.has(subject);
    });
  }

  /**
   * The most recorded commits {@link landsOnComplete} asks the forge about:
   * the newest ones, so a quest with a long commit trail costs a bounded
   * number of compare calls.
   */
  public static readonly COMMITS_CHECKED = 5;

  /**
   * The quests a commit message names, as the landing of a push reads them.
   */
  public static readonly NAMED = /(?<![\w#])#Q(\d{1,9})\b/gi;

  /**
   * Whether completing this quest now makes it `landing` (#E243, #Q5739):
   * its project has a repository, and either the branch it was recorded on
   * (#Q5815) or its Quest Flow branch (`e/<n>` for an epic's quest, `q/<id>`
   * for a loose one) has commits the default branch lacks, or a commit
   * recorded on the quest is in the repository and not on the default branch
   * (#Q5793). A run's shared `b/<job>` branch and an epic's `e/<n>` hold
   * other quests' commits too, so there one of them must be this quest's
   * (#Q6062, #Q6193, {@link holdsWorkOf}). The recorded commit catches work pushed
   * to a branch the Lander never discovers (a `lore/job-*` branch, say):
   * the quest then shows `landing` rather than a `completed` nothing landed.
   * A commit a push to the default branch attached (`source`) is on it
   * already, and is not asked about; nor is one recorded before the quest
   * last landed, since landing stacks with cherry-pick, which leaves the
   * recorded sha off the default branch for good once its copy is on it.
   *
   * A repository that does not answer leaves the quest `landing` (#Q6371):
   * read as "nothing to land", its commit would never be stacked.
   *
   * Somebody waits on the answer, and each question may be a call to a forge:
   * what it already said is kept for the length of this check (#Q6528).
   */
  async landsOnComplete(
    quest: Pick<Quest, "shortId" | "projectId"> & {
      branch?: Quest["branch"];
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
    // The branch it was recorded on first (#Q5815), then its Quest Flow
    // name, then its recorded commits.
    const named = epic
      ? questFlowBranchOf({ kind: "epic", number: epic.number })
      : questFlowBranchOf({ kind: "quest", shortId: quest.shortId });
    const answers: GitAnswers = new Map();
    for (const branch of new Set([quest.branch ?? named, named])) {
      const holds = await this.holdsWorkOf(quest, branch, answers);
      if (holds === undefined) return this.landsUnanswered(quest);
      if (holds) return true;
    }
    return (
      (await this.holdsRecordedCommit(quest, answers)) ??
      this.landsUnanswered(quest)
    );
  }

  protected landsUnanswered(quest: Pick<Quest, "shortId" | "projectId">): true {
    this.log.warn(
      "Quest completed as landing: its repository did not say whether it has work to land",
      { projectId: quest.projectId, quest: quest.shortId },
    );
    return true;
  }

  /**
   * Whether a commit recorded on the quest since it last landed is in the
   * repository and off its default branch (#Q5793), or undefined when the
   * repository did not answer.
   */
  protected async holdsRecordedCommit(
    quest: Pick<Quest, "projectId"> & {
      commits?: Quest["commits"];
      history?: Quest["history"];
      landingAt?: Quest["landingAt"];
    },
    answers?: GitAnswers,
  ): Promise<boolean | undefined> {
    for (const commit of this.recordedToLand(quest)) {
      const unmerged = await this.gitBranches.hasUnmergedCommit(
        quest.projectId,
        commit.sha,
        answers,
      );
      if (unmerged !== false) return unmerged;
    }
    return false;
  }

  /**
   * The newest commits recorded on the quest since it last landed. A commit
   * a push attached while the quest is `landing` only mentions it, or it
   * would have landed (#Q6468): it says nothing of those recorded before.
   */
  protected recordedToLand(quest: {
    commits?: Quest["commits"];
    history?: Quest["history"];
    landingAt?: Quest["landingAt"];
  }): NonNullable<Quest["commits"]> {
    const { landingAt } = quest;
    const landedAt = [
      ...(quest.commits ?? [])
        .filter((it) => it.source && (!landingAt || it.at <= landingAt))
        .map((it) => it.at),
      ...(quest.history ?? [])
        .filter((it) => it.action === "landed")
        .map((it) => it.at),
    ].reduce((latest, at) => (at > latest ? at : latest), "");
    return (quest.commits ?? [])
      .filter((it) => !it.source && it.at > landedAt)
      .slice(-QuestLandingService.COMMITS_CHECKED);
  }

  /**
   * Whether `branch` has commits the default branch lacks that are this
   * quest's ({@link ownCommits}).
   *
   * The branch itself is read, not only the quest's trail, which may not
   * hold a commit pushed a moment ago. A repository that cannot list the
   * commits leaves the quest `landing`. Undefined when the repository did not
   * say whether the branch has any.
   */
  protected async holdsWorkOf(
    quest: Pick<Quest, "shortId" | "projectId"> & {
      commits?: Quest["commits"];
    },
    branch: string,
    answers?: GitAnswers,
  ): Promise<boolean | undefined> {
    const unmerged = await this.gitBranches.hasUnmergedBranch(
      quest.projectId,
      branch,
      answers,
    );
    if (!unmerged) return unmerged;
    const kind = parseQuestFlowBranch(branch)?.kind;
    if (kind !== "batch" && kind !== "epic") return true;
    const commits = await this.gitBranches.unmergedCommits(
      quest.projectId,
      branch,
      answers,
    );
    if (!commits) return true;
    return this.ownCommits(quest, branch, commits).length > 0;
  }

  /**
   * Which of a branch's unmerged commits are this quest's. Every commit of
   * its `q/<id>` is. A run's shared `b/<job>` (#Q6062) and an epic's `e/<n>`
   * (#Q6193) hold other quests' commits, which nothing would clear its
   * `landing` for; there, one of them is this quest's when it:
   *
   * - names it (`#Q<n>`);
   * - is recorded on it, whatever the length of the sha;
   * - names no quest, so nobody can say whose it is: `landing` shows it to a
   *   person, where `completed` would hide work that never landed.
   */
  protected ownCommits(
    quest: Pick<Quest, "shortId"> & { commits?: Quest["commits"] },
    branch: string,
    commits: GitUnmergedCommit[],
  ): GitUnmergedCommit[] {
    const kind = parseQuestFlowBranch(branch)?.kind;
    if (kind !== "batch" && kind !== "epic") return commits;
    const recorded = (quest.commits ?? []).map((it) => it.sha.toLowerCase());
    return commits.filter((commit) => {
      const named = [...commit.message.matchAll(QuestLandingService.NAMED)];
      return (
        named.length === 0 ||
        named.some((match) => Number(match[1]) === quest.shortId) ||
        recorded.some((sha) => commit.sha.toLowerCase().startsWith(sha))
      );
    });
  }

  /**
   * Whether the remote holds nothing of a landing source (#Q6193): neither
   * its branch, nor one its quests are named by, nor a commit recorded on
   * one of them. False when the repository cannot say.
   */
  protected async isGone(
    projectId: number,
    branch: string,
    source: { quests: Quest[]; epic?: Epic },
  ): Promise<boolean> {
    const branches = new Set([
      branch,
      ...source.quests.map((quest) =>
        source.epic
          ? questFlowBranchOf({ kind: "epic", number: source.epic.number })
          : questFlowBranchOf({ kind: "quest", shortId: quest.shortId }),
      ),
    ]);
    for (const name of branches) {
      const holds = await this.gitBranches.holdsBranch(projectId, name);
      if (holds !== false) return false;
    }
    for (const quest of source.quests) {
      if ((await this.holdsRecordedCommit(quest)) !== false) return false;
    }
    return true;
  }

  /**
   * Quests leave `landing` for `completed`, each once: the write is
   * conditioned on `landingAt` still being set, and only the quests it moved
   * are answered and record an event. The entry of a landing the Lander's
   * `run` made is signed, and its account is the one that run works for; the
   * status event's actor stays who completed the quest.
   *
   * One write per distinct history entry, so one for the quests a run landed
   * and one per account for the others, then one batch of events: a push may
   * land dozens of quests (#Q6696).
   */
  protected async land(
    projectId: number,
    landings: ReadonlyArray<{ quest: Quest; by?: string; run?: LandingRun }>,
  ): Promise<Quest[]> {
    const at = this.dateTime.nowISOString();
    const actors = new Map<number, string | undefined>();
    const groups = new Map<
      string,
      { entry?: QuestHistoryEntry; ids: number[] }
    >();
    for (const { quest, by, run } of landings) {
      const actor = by ?? quest.completedBy ?? quest.acceptedBy ?? undefined;
      actors.set(quest.id, actor);
      const entry = run
        ? this.entries.signedAs(
            { at, by: run.userId, action: "landed" },
            run.bot,
          )
        : actor
          ? this.entries.own({ at, by: actor, action: "landed" })
          : undefined;
      const key = JSON.stringify(entry ?? null);
      const group = groups.get(key) ?? { entry, ids: [] };
      group.ids.push(quest.id);
      groups.set(key, group);
    }
    const moved = new Set<number | string>();
    const landed = () =>
      landings.map(({ quest }) => quest).filter((quest) => moved.has(quest.id));
    try {
      for (const { entry, ids } of groups.values()) {
        const history: SqlLike = entry
          ? this.sqlx.jsonArrayAppend(sql`history`, entry)
          : sql`history`;
        const updated = await this.quests.updateMany(
          { id: { inArray: ids }, landingAt: { isNotNull: true } },
          { landingAt: null, history } as never,
        );
        for (const id of updated) moved.add(id);
      }
    } finally {
      // Landed: `landing` to `completed` (#Q5804). Also when a later write
      // failed: a quest already moved is not found again by the next try.
      await this.statusEvents.changedMany(
        projectId,
        landed().map((quest) => ({ quest, actorId: actors.get(quest.id) })),
        "landing",
        "completed",
      );
    }
    return landed();
  }

  // ---- Mark landed ------------------------------------------------------

  /**
   * Mark landed (review 27): a member clears `landing` by hand, when the
   * work shipped another way or its branch was dropped and the work kept. A
   * quest: its `landingAt`. An epic: every landing quest of it, then the
   * epic completes. The branch is left alone. Refused to job keys, a bot's
   * included.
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
      await this.land(quest.projectId, [{ quest, by: user.id }]);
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
    const landed = await this.land(
      epic.projectId,
      landing.map((quest) => ({ quest, by: user.id })),
    );
    const done = landed.map((quest) => quest.shortId);
    const epicCompleted = await this.workflow.landIfCleared(epic.id, user);
    return { quests: done, epicCompleted };
  }

  protected async refuseJobKey(user: UserAccountToken): Promise<void> {
    const keys = this.alepha.inject(JobKeyService);
    const key =
      (await keys.scopeOf(user).catch(() => undefined)) ??
      (await keys.current().catch(() => undefined));
    if (!key || keys.isChatCall(key)) return;
    throw new ForbiddenError(
      "An agent job cannot mark work landed: the landing job lands it, or a member marks it",
    );
  }
}
