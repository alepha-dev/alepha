import { projects } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, SqlExpressionProvider, sql } from "alepha/orm";

import { quests } from "../entities/quests.ts";
import { QuestHistoryEntries } from "../services/QuestHistoryEntries.ts";
import { QuestStatusEvents } from "../services/QuestStatusEvents.ts";

/**
 * A member who leaves a project, or is removed from it, hands back the quests
 * assigned to them and not completed, started or not: they return to the
 * backlog unassigned rather than stay with somebody who can no longer work
 * them. It keys on the assignee (`acceptedBy`), so since #E196 it also frees
 * the planned `todo` quests they were assigned, and their reminders go with
 * them.
 *
 * Each quest freed gets an `unassigned` history line (#Q4871), by whoever
 * removed the member, or the member when they left: the discussion and the
 * flow reports say why it became nobody's, and a later hand-back reading
 * the assignment moves (`UnfinishedJobQuests.assignedBeforeStart`) no
 * longer takes the old `assigned` line for the current one. Appended in
 * SQL, in the one write, so a line added meanwhile survives.
 *
 * Each quest whose status moves (an `in_progress` one back to `todo`)
 * records `quest.status_changed` (#Q5832).
 *
 * Work's own subscriber to the organization event (#E75, #Q2623): core's
 * `OrganizationHooks` audits the departure and reads no quest.
 */
export class QuestMemberRemoval {
  protected readonly projects = $repository(projects);
  protected readonly quests = $repository(quests);
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly statusEvents = $inject(QuestStatusEvents);
  protected readonly entries = $inject(QuestHistoryEntries);

  protected readonly onMemberRemoved = $hook({
    on: "organization:member:removed",
    handler: async ({ organizationId, userId, actor }) => {
      const project = await this.projects.getOne({
        where: { organizationId: { eq: organizationId } },
      });
      const where = {
        projectId: { eq: project.id },
        acceptedBy: { eq: userId },
        completedAt: { isNull: true },
      } as const;
      const before = await this.quests.findMany({ where });
      const unassigned = await this.entries.signed({
        at: this.dateTime.nowISOString(),
        by: actor.id,
        action: "unassigned",
      });
      await this.statusEvents.trackMany(before, actor.id, () =>
        this.quests.updateMany(where, {
          acceptedAt: null,
          acceptedBy: null,
          agentJobId: null,
          agentName: null,
          agentBot: null,
          branch: null,
          kanbanColumn: null,
          reminderInterval: null,
          reminderNextAt: null,
          history: this.sqlx.jsonArrayAppend(sql`history`, unassigned),
        } as never),
      );
    },
  });
}
