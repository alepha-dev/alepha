import { projects } from "@lore/core/schemas";
import { $hook } from "alepha";
import { $repository } from "alepha/orm";

import { quests } from "../entities/quests.ts";

/**
 * A member who leaves a project, or is removed from it, hands back the quests
 * assigned to them and not completed, started or not: they return to the
 * backlog unassigned rather than stay with somebody who can no longer work
 * them. It keys on the assignee (`acceptedBy`), so since #E196 it also frees
 * the planned `todo` quests they were assigned, and their reminders go with
 * them.
 *
 * Work's own subscriber to the organization event (#E75, #Q2623): core's
 * `OrganizationHooks` audits the departure and reads no quest.
 */
export class QuestMemberRemoval {
  protected readonly projects = $repository(projects);
  protected readonly quests = $repository(quests);

  protected readonly onMemberRemoved = $hook({
    on: "organization:member:removed",
    handler: async ({ organizationId, userId }) => {
      const project = await this.projects.getOne({
        where: { organizationId: { eq: organizationId } },
      });
      await this.quests.updateMany(
        {
          projectId: { eq: project.id },
          acceptedBy: { eq: userId },
          completedAt: { isNull: true },
        },
        {
          acceptedAt: null,
          acceptedBy: null,
          agentJobId: null,
          agentName: null,
          kanbanColumn: null,
          reminderInterval: null,
          reminderNextAt: null,
        },
      );
    },
  });
}
