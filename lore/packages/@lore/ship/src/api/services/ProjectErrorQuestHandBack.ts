import { ResourceRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, DbEntityNotFoundError } from "alepha/orm";

import { projectErrors } from "../entities/projectErrors.ts";
import { QUEST_STATUS_PREFIX } from "../schemas/projectErrorQuestStatus.ts";
import { ProjectErrorThread } from "./ProjectErrorThread.ts";

/**
 * Hands a forwarded error back to the inbox when its quest is deleted.
 *
 * `error_forward` is one-way: it refuses an error already carrying a
 * `quest:` status. Without this the row is stranded: invisible in the inbox
 * because its status is not `open`, un-forwardable because it looks handled,
 * and pointing at a quest that 404s. The failure it reported goes on
 * happening with nothing left to surface it.
 *
 * Reopening does not contradict the rule that a triage decision survives the
 * next batch (see `absorbErrors`). That rule protects a decision from being
 * undone by NOISE; deleting the quest is the owner deliberately withdrawing
 * the decision, which is the opposite.
 *
 * Deploy subscribes to the `quest` kind's deletion on the core registry, so
 * Work's delete path never reads `projectErrors` (#E75, #Q2610). With no Work
 * module registered the subscription never fires.
 */
export class ProjectErrorQuestHandBack {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly projectErrors = $repository(projectErrors);
  protected readonly thread = $inject(ProjectErrorThread);

  constructor() {
    this.resources.onDeleted("quest", async (event) => {
      const targetStatus = `${QUEST_STATUS_PREFIX}${event.id}`;
      // Query directly by status so every error group linked to this quest
      // (many-to-one, #Q5385) is handed back even if its id is in
      // `projectErrorIds` or only recorded on the error row. Not by project:
      // the quest's id is global, and an app that moved took its errors to
      // another project than their quest's (#Q6238).
      const rows = await this.projectErrors.findMany({
        where: { status: { eq: targetStatus } },
        columns: ["id"],
      });
      for (const row of rows) {
        // Only if it still points HERE, checked by the write itself (#Q2550):
        // an error re-forwarded to another quest belongs to that one now, and
        // must not be reopened by this delete. A miss means somebody else moved
        // it, which is fine.
        const handedBack = await this.projectErrors
          .updateOne(
            {
              id: { eq: row.id },
              status: { eq: targetStatus },
            },
            { status: "open", resolvedAt: null },
          )
          .catch((error: unknown) => {
            if (!(error instanceof DbEntityNotFoundError)) throw error;
            return undefined;
          });
        // Only when the write hit (#E185): Lore reopened it, nobody did.
        if (handedBack) {
          await this.thread.record(row.id, "handed_back", {
            questId: Number(event.id),
          });
        }
      }
    });
  }
}
