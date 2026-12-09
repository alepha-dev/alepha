import { ProjectController } from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { BadRequestError } from "alepha/server";

/**
 * A member as `getProjectUsers` answers them.
 */
export type ProjectMember = Awaited<
  ReturnType<ProjectController["getProjectUsers"]>
>[number];

/**
 * A project member named by a tool (#E196): their handle, which is the
 * account's `username`, or their user id. One resolver serves
 * `quest_assign`, `quest_create`'s `assignee` and `quest_list`'s assignee
 * filter, so the three accept the same words and refuse them the same way.
 *
 * It reads the list the assignee picker reads (`getProjectUsers` with
 * `assignable`), as the caller, so it sees exactly the members they may see.
 */
export class ProjectMemberResolver {
  protected readonly alepha = $inject(Alepha);

  /**
   * Resolved on use, never held as a field: a field would make the
   * controller injected by a boot service (#Q3399).
   */
  protected projects(): ProjectController {
    return this.alepha.inject(ProjectController);
  }

  /**
   * The project's members, each with whether a quest can be handed to them.
   */
  async members(projectId: number): Promise<ProjectMember[]> {
    return await this.projects().getProjectUsers({
      params: { id: projectId },
      query: { assignable: true },
    });
  }

  /**
   * The member `handle` names (a `username`, with or without its `@`, or a
   * user id), or undefined.
   */
  find(members: ProjectMember[], handle: string): ProjectMember | undefined {
    const wanted = handle.trim().replace(/^@/, "").toLowerCase();
    return members.find(
      (member) =>
        member.id.toLowerCase() === wanted ||
        member.username?.toLowerCase() === wanted,
    );
  }

  /**
   * The member a quest can be assigned to, or a refusal naming the members
   * who can be.
   */
  async assignable(projectId: number, handle: string): Promise<ProjectMember> {
    const members = await this.members(projectId);
    const found = this.find(members, handle);
    if (found?.assignable) return found;
    const who = members
      .filter((member) => member.assignable)
      .map((member) => member.username ?? member.id)
      .join(", ");
    throw new BadRequestError(
      found
        ? `Cannot assign to ${handle}: their rank in this project cannot work on quests (quest:update). Members who can: ${who || "none"}.`
        : `No member of this project is named ${handle}. Members who can be assigned a quest: ${who || "none"} (project_info lists them).`,
    );
  }
}
