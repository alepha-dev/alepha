import { BotSignatures, type SignedBotLookup } from "@lore/core/api";
import { formatReference, questFlowBranchOf } from "@lore/core/schemas";
import { $inject } from "alepha";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError } from "alepha/server";

import type { Quest } from "../entities/quests.ts";
import type { QuestReleaseWait } from "../schemas/questReleaseWaitSchema.ts";
import type {
  QuestResource,
  QuestStatus,
} from "../schemas/questResourceSchema.ts";
import { ReleaseGateService } from "./ReleaseGateService.ts";

/**
 * Maps a quest entity to a quest resource with computed metadata.
 */
export class QuestResourceMapper {
  protected readonly signatures = $inject(BotSignatures);
  protected readonly releaseGate = $inject(ReleaseGateService);

  /**
   * Derive the lifecycle status from the timestamp columns.
   *
   * The single source of truth for "what state is this quest in" — the
   * resource metadata, the controller's transition guards and the MCP
   * tools all read it from here rather than re-deriving it, so a change
   * to the precedence cannot leave one caller disagreeing with another.
   */
  questStatus(
    quest: Pick<
      Quest,
      | "acceptedAt"
      | "completedAt"
      | "landingAt"
      | "reviewAt"
      | "shelvedAt"
      | "heldAt"
      | "draftAt"
    >,
  ): QuestStatus {
    // Shelving is only reachable from "todo", so `shelvedAt` never
    // coexists with the other two. The precedence is defensive:
    // a real accept/complete always wins over a stale shelf.
    //
    // `heldAt` sits BELOW `completedAt` and ABOVE `acceptedAt`, and both
    // placements are decisions. Above `acceptedAt`, because a hold is
    // what the reader needs to see: the assignee is still recorded and
    // comes back untouched when the hold lifts, which is what makes
    // "on_hold" derivable at all. Below `completedAt`, because `holdQuest`
    // refuses a completed quest and `completeQuest` refuses a held one,
    // so the two cannot legitimately coexist — and if a row ever carries
    // both, the completion is the one that actually happened.
    //
    // `reviewAt` sits BELOW `heldAt` and ABOVE `acceptedAt` (#E241, #Q5712):
    // `acceptedAt` stays set underneath so Request Changes clears `reviewAt`
    // and returns cleanly to `in_progress`, while Approve moves to `landing`.
    //
    // `draftAt` sits BELOW `shelvedAt` and ABOVE nothing but `todo` (#E178):
    // a draft only ever replaces `todo`. A quest of a draft epic that is
    // shelved or held keeps `draftAt` underneath and reads `shelved` or
    // `on_hold`, which is what happened to it; unshelved or unheld, it reads
    // `draft` again with nothing to restore. Accept and hold refuse a quest
    // carrying it, so it never sits under `acceptedAt` legitimately, and if
    // it ever does, the accept is the one that happened.
    //
    // `landingAt` only ever sits beside `completedAt` (#Q5099): a completed
    // quest whose branch or pull request is not merged yet reads `landing`.
    return quest.completedAt
      ? quest.landingAt
        ? "landing"
        : "completed"
      : quest.heldAt
        ? "on_hold"
        : quest.reviewAt
          ? "review"
          : quest.acceptedAt
            ? "in_progress"
            : quest.shelvedAt
              ? "shelved"
              : quest.draftAt
                ? "draft"
                : "todo";
  }

  /**
   * One quest as `reader` sees it, with every bot its feed names (#E251).
   */
  public async mapQuestToResource(
    quest: Quest,
    reader: UserAccountToken | undefined,
  ): Promise<QuestResource> {
    const [botOf, waitOf] = await Promise.all([
      this.signatures.resolve(quest.projectId, reader, [
        quest.createdByBot,
        quest.completedByBot,
        quest.agentBot,
        ...quest.history.map((entry) => entry.bot),
      ]),
      this.releaseWaits(quest.projectId, [quest]),
    ]);
    return this.resourceOf(quest, botOf, true, waitOf(quest));
  }

  /**
   * A list or a board of one project's quests: only the bot working each is
   * resolved, in one read for all of them.
   */
  public async mapQuestsToResources(
    rows: readonly Quest[],
    reader: UserAccountToken | undefined,
  ): Promise<QuestResource[]> {
    const projectId = rows[0]?.projectId;
    if (projectId === undefined) return [];
    const [botOf, waitOf] = await Promise.all([
      this.signatures.resolve(
        projectId,
        reader,
        rows.map((quest) => quest.agentBot),
      ),
      this.releaseWaits(projectId, rows),
    ]);
    return rows.map((quest) =>
      this.resourceOf(quest, botOf, false, waitOf(quest)),
    );
  }

  /**
   * The release each unstarted quest waits for (#Q6321). A started, finished
   * or shelved one waits for none, and a set without any reads nothing.
   */
  protected async releaseWaits(projectId: number, rows: readonly Quest[]) {
    const unstarted = (quest: Quest) =>
      !quest.acceptedAt && !quest.completedAt && !quest.shelvedAt;
    const waitOf = await this.releaseGate.waitsOf(
      projectId,
      rows.filter(unstarted),
    );
    return (quest: Quest) => (unstarted(quest) ? waitOf(quest) : undefined);
  }

  protected resourceOf(
    row: Quest,
    botOf: SignedBotLookup,
    feed: boolean,
    waitsForRelease: QuestReleaseWait | undefined,
  ): QuestResource {
    // The stored signatures stay here: each carries a job id.
    const { createdByBot, completedByBot, agentBot, history, ...quest } = row;
    const objectives = quest.objectives;

    const completedObjectives = objectives.filter((o) => o.completed).length;
    // Deliberately disjoint from `completed`: `completeQuest` refuses to
    // waive an objective that is already ticked, so no objective is ever
    // both, and a reader can trust `completed` to mean work that happened.
    const waivedObjectives = objectives.filter((o) => o.waivedReason).length;

    let totalTimeSpent = 0;
    for (const session of quest.timerSessions) {
      if (session.stoppedAt) {
        totalTimeSpent += Math.round(
          (new Date(session.stoppedAt).getTime() -
            new Date(session.startedAt).getTime()) /
            1000,
        );
      }
    }

    return {
      ...quest,
      createdByBot: feed ? botOf(createdByBot) : undefined,
      completedByBot: feed ? botOf(completedByBot) : undefined,
      agentBot: botOf(agentBot),
      history: history.map(({ bot, ...entry }) => {
        const signed = feed ? botOf(bot) : undefined;
        return signed ? { ...entry, bot: signed } : entry;
      }),
      objectives,
      metadata: {
        status: this.questStatus(row),
        objectivesProgress: {
          completed: completedObjectives,
          waived: waivedObjectives,
          total: objectives.length,
        },
        totalTimeSpent,
        ...(waitsForRelease ? { waitsForRelease } : {}),
        // The branch a job recorded (#Q5815), else a loose quest's own.
        ...(quest.branch
          ? { branch: quest.branch }
          : quest.epicId == null
            ? {
                branch: questFlowBranchOf({
                  kind: "quest",
                  shortId: quest.shortId,
                }),
              }
            : {}),
      },
    };
  }

  /**
   * Assert that `quest` is in one of the `allowed` lifecycle statuses before
   * performing `action`, throwing a descriptive `BadRequestError` otherwise.
   */
  public assertTransition(
    quest: Quest,
    action: string,
    allowed: QuestStatus[],
  ): void {
    const status = this.questStatus(quest);
    if (!allowed.includes(status)) {
      if (status === "on_hold") {
        throw new BadRequestError(
          `Cannot ${action} quest ${formatReference("quest", quest.shortId)}: it is on hold. Lift the hold first, then ${action} it.`,
        );
      }
      if (status === "draft") {
        const ref = formatReference("quest", quest.shortId);
        throw new BadRequestError(
          quest.epicId != null
            ? `Cannot ${action} quest ${ref}: it is a draft, because its epic is not marked ready yet. Its quests become ready together when the epic is marked ready (epic_set_status, or lore epic set status).`
            : `Cannot ${action} quest ${ref}: it is a draft, not ready to be taken. Mark it ready first, then ${action} it.`,
        );
      }
      const expected = allowed.map((s) => `"${s}"`).join(" or ");
      throw new BadRequestError(
        `Cannot ${action} quest ${formatReference("quest", quest.shortId)}: it is "${status}", expected ${expected}.`,
      );
    }
  }
}
