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
   * The project's members without `assignable`: one read fewer, for a
   * caller that only maps ids to handles.
   */
  protected async plainMembers(projectId: number): Promise<ProjectMember[]> {
    return await this.projects().getProjectUsers({
      params: { id: projectId },
      query: {},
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
   * Each user id's handle (`username`, or the id when they have none) among
   * the project's members, for the rows a tool answers (#Q4822). One read,
   * skipped when no id is given; an id that is no longer a member reads as
   * itself.
   */
  async handles(
    projectId: number,
    ids: Array<string | undefined>,
  ): Promise<(id: string | undefined) => string | undefined> {
    if (!ids.some(Boolean)) return () => undefined;
    const members = await this.plainMembers(projectId);
    const byId = new Map(
      members.map((member) => [member.id, member.username ?? member.id]),
    );
    return (id) => (id ? (byId.get(id) ?? id) : undefined);
  }

  /**
   * The `assignee` filter as `getQuests` takes it (#Q4822): `me`, `none`
   * and `agent` as they are, a handle or id resolved to the member's id.
   * A handle naming nobody is refused with who the members are, rather than
   * filtering on nothing.
   */
  async filter(projectId: number, assignee: string): Promise<string> {
    const keyword = assignee.trim().toLowerCase();
    if (["me", "none", "agent"].includes(keyword)) return keyword;
    const members = await this.members(projectId);
    const found = this.find(members, assignee);
    if (found) return found.id;
    const who = members.map((member) => member.username ?? member.id);
    throw new BadRequestError(
      `No member of this project is named ${assignee}. Members: ${who.join(", ") || "none"} (project_info lists them); or me, none, agent.`,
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
