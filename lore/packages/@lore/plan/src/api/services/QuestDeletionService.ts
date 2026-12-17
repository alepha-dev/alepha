import {
  CommentService,
  ResourceLinkService,
  ResourceRegistry,
  auditActor,
  auditScope,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { type Quest, quests } from "../entities/quests.ts";
import { PlanAudits } from "./PlanAudits.ts";
import { PlanCommentSubjects } from "./PlanCommentSubjects.ts";

/**
 * The one way a quest row goes: `QuestController.deleteQuest` for a single
 * quest, and `EpicController.deleteEpic` for every quest of the epic it
 * deletes (#Q2666). Who may delete, and whether the quest's epic allows it,
 * is the caller's to check first; this is only what a delete DOES, so the
 * two paths cannot drift on it.
 *
 * All five mutations (clearing dependents' `dependsOn`, notifying deletion
 * subscribers such as Deploy's `ProjectErrorQuestHandBack`, removing outbound
 * links, deleting the quest row, and clearing its comments) run inside a
 * single transaction (#Q5473) so a failure partway rolls back every earlier
 * write. Best-effort side effects (`LoreAuditService`, error thread events)
 * defer via `DatabaseProvider.afterCommit`.
 */
export class QuestDeletionService {
  protected readonly database = $inject(DatabaseProvider);
  protected readonly quests = $repository(quests);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly linkService = $inject(ResourceLinkService);
  protected readonly audits = $inject(PlanAudits);
  protected readonly comments = $inject(CommentService);

  async delete(
    quest: Quest,
    user: UserAccountToken | undefined,
  ): Promise<void> {
    await this.database.transactional(async () => {
      // Clear dependents' `dependsOn` so the dependency graph does not keep
      // edges to a deleted quest. `null`, not `undefined`: the repository
      // strips undefined keys from an update, which made this a no-op.
      await this.quests.updateMany(
        { dependsOn: { eq: quest.id } },
        { dependsOn: null },
      );

      // Whoever subscribed to a quest's deletion runs now, with the row
      // still readable: Deploy hands a forwarded error back to its inbox
      // (`ProjectErrorQuestHandBack`). Through the registry, so this module never
      // reads `projectErrors` (#E75, #Q2610).
      await this.resources.deleted({
        kind: "quest",
        id: quest.id,
        projectId: quest.projectId,
        row: quest,
      });

      // `folio_links.from_id` is not a foreign key, so nothing in the
      // database clears this quest's outbound links — see
      // `ResourceLinkService.deleteLinksFrom`. Inbound rows are left alone on
      // purpose: a reference to a deleted quest is a broken link, which is
      // what the reader should see.
      await this.linkService.deleteLinksFrom({ kind: "quest", id: quest.id });
      await this.quests.deleteById(quest.id);
      // Its discussion goes with it, by hand (#E185): the comments are rows of
      // core's table, and nothing cascades from a quest any more.
      await this.comments.deleteForSubjects(PlanCommentSubjects.QUEST, [
        quest.id,
      ]);

      // Logged from the row the caller read: once it is gone, an id names
      // nothing and the feed has no title to print. Same row shape as
      // `QuestController.logQuest`; `LoreAuditService` defers until commit.
      await this.audits.quest.logSuccess("delete", {
        ...auditActor(user),
        ...auditScope(quest.projectId),
        resourceType: "quest",
        resourceId: String(quest.shortId),
        description: quest.title,
      });
    });
  }
}
