import { $inject } from "alepha";
import {
  type OrganizationMember,
  organizationMembers,
  RankService,
} from "alepha/api/organizations";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import type { Project } from "../entities/projects.ts";
import type { User } from "../entities/users.ts";
import { coreRelations } from "../relations/coreRelations.ts";
import type { ProjectResource } from "../schemas/projectResourceSchema.ts";
import type { ProjectUserResource } from "../schemas/projectUserSchema.ts";
import { ProjectResourceMapper } from "./ProjectResourceMapper.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Membership reads shared across project endpoints, activity feeds, and
 * cross-package callers (#E230, #Q5468).
 *
 * Distinct from `ProjectRoster`, which returns notification-only entries
 * excluding deleted accounts.
 */
export class ProjectMembershipService {
  protected readonly log = $logger();
  protected readonly organizationMembers = $repository(organizationMembers);
  protected readonly projectsWith = $repository(coreRelations, "projects");
  protected readonly membersWith = $repository(
    coreRelations,
    "organizationMembers",
  );
  protected readonly usersWith = $repository(coreRelations, "users");
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly projectMapper = $inject(ProjectResourceMapper);
  protected readonly ranks = $inject(RankService);

  /**
   * Every project the user is a member of, newest activity first, unpaged.
   *
   * ⚠️ What a server-side caller wanting the WHOLE list uses, never
   * `getMyProjects()`: that action takes `pageQuerySchema`, whose `size`
   * defaults to 10, so a call with no query silently answers the first page.
   * MCP's `project_list` and `project_name` lookup did exactly that until
   * #Q2689, and lost every project past the tenth.
   */
  public async listProjectsOf(
    userId: string,
    select: (all: Project[]) => Project[] = (all) => all,
  ): Promise<ProjectResource[]> {
    // Membership is a many-to-many through `members`, so the two-step
    // fetch-ids-then-fetch-rows collapses into the relation itself.
    const me = await this.usersWith.findById(userId, {
      include: {
        projects: {
          orderBy: { column: "updatedAt", direction: "desc" },
        },
      },
    });

    const rows = select(me?.projects ?? []);
    // One query for the rows, never one per row: `inArray` over the ids the
    // list already holds, the same shape `countByProjectIds` uses on the
    // Home overview.
    const byProject = await this.projectSecurity.capabilityRowsForProjects(
      rows.map((it) => it.id),
    );

    return rows.map((it) =>
      this.projectMapper.toResource(it, byProject.get(it.id) ?? []),
    );
  }

  /**
   * A project's members, gate already passed.
   */
  public async membersOf(projectId: number): Promise<User[]> {
    // One statement: the membership hop through `members` is the
    // relation's business, not the handler's. No duplicates to guard
    // against — `members` is unique on (userId, projectId).
    const project = await this.projectsWith.findById(projectId, {
      include: { members: true },
    });

    return project?.members ?? [];
  }

  /**
   * Project user cards, optionally annotated with rank names or quest
   * assignability.
   */
  public async getProjectUsers(
    projectId: number,
    query: { assignable?: boolean; ranks?: boolean },
    user?: UserAccountToken,
  ): Promise<ProjectUserResource[]> {
    // Independent reads, side by side (#E196): `project_info` lists the
    // members, and each sequential read there is a trip.
    const [members, full, rankOf, holders] = await Promise.all([
      this.membersOf(projectId),
      this.callerHolds(projectId, "member:read", user),
      query.ranks
        ? this.rankNamesOf(projectId)
        : (): string | undefined => undefined,
      // One read of the members and one of the rank definitions, cached:
      // who may be handed a quest (#Q3648).
      query.assignable
        ? this.projectSecurity
            .organizationIdOf(projectId)
            .then((organizationId) =>
              this.ranks.holdersOf(organizationId, "quest:update"),
            )
        : undefined,
    ]);
    const card = (member: (typeof members)[number]) => {
      const rank = rankOf(member.id);
      return {
        ...this.projectUser(member, full),
        ...(rank ? { rank } : {}),
      };
    };
    if (!holders) {
      return members.map(card);
    }
    const assignable = new Set(holders);
    return members.map((member) => ({
      ...card(member),
      assignable: assignable.has(member.id),
    }));
  }

  /**
   * Full project membership records with attached user rows, owner first then
   * oldest member first.
   */
  public async getProjectMembers(
    projectId: number,
  ): Promise<Array<OrganizationMember & { user: User }>> {
    const projectMembers = await this.membersWith.findMany({
      where: {
        organizationId: {
          eq: await this.projectSecurity.organizationIdOf(projectId),
        },
      },
      include: { user: true },
    });

    const membersWithUsers: Array<
      OrganizationMember & {
        user: User;
      }
    > = [];

    for (const member of projectMembers) {
      if (!member.user) {
        // A membership whose account is gone. The row survives the user by
        // design, but the members list has nothing to show for it.
        this.log.warn(
          `User with id ${member.userId} not found for member ${member.id}`,
        );
        continue;
      }
      membersWithUsers.push({ ...member, user: member.user });
    }

    // Sort by owner first, then by creation date.
    //
    // Off `rank`, not off the frozen `owner` boolean: that column's database
    // default is `true` and cannot be changed, so it is only ever as correct
    // as its writers, and it has two of them. `rank` is the one answer.
    const isOwner = (member: { rank?: string }) => member.rank === "owner";

    return membersWithUsers.sort((a, b) => {
      if (isOwner(a) && !isOwner(b)) return -1;
      if (!isOwner(a) && isOwner(b)) return 1;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }

  /**
   * Each member's rank NAME in this project, by user id (#Q3829): the
   * membership rows and the rank definitions, two reads for the whole list.
   * A member with no stored rank holds `member`, as everywhere else.
   */
  protected async rankNamesOf(
    projectId: number,
  ): Promise<(userId: string) => string | undefined> {
    const organizationId =
      await this.projectSecurity.organizationIdOf(projectId);
    const [rows, ranks] = await Promise.all([
      this.organizationMembers.findMany({
        where: { organizationId: { eq: organizationId } },
        columns: ["userId", "rank"],
      }),
      this.ranks.ranksOf(organizationId),
    ]);
    const keyOf = new Map(
      rows.map((row) => [row.userId, row.rank ?? "member"]),
    );
    const nameOf = new Map(ranks.map((rank) => [rank.key, rank.name]));
    return (userId) => {
      const key = keyOf.get(userId);
      return key ? (nameOf.get(key) ?? key) : undefined;
    };
  }

  /**
   * A member as {@link getProjectUsers} returns them: the public card, plus
   * the email for a caller holding `member:read`.
   *
   * A custom rank without `member:read` reads the list as name and avatar
   * only. `username`
   * falls back to the email's local part, which is what `displayName` would
   * have shown, so the card still reads as the same person.
   */
  protected projectUser(
    member: { id: string } & ProjectUserResource,
    full: boolean,
  ): ProjectUserResource {
    const card: ProjectUserResource = {
      id: member.id,
      username:
        member.username ??
        (full ? undefined : member.email?.split("@")[0] || undefined),
      firstName: member.firstName,
      lastName: member.lastName,
      picture: member.picture,
    };
    return full ? { ...card, email: member.email } : card;
  }

  /**
   * Whether the caller's rank in this project grants `permission`, for a
   * route the floor already admitted them to.
   *
   * No caller (an internal read with no request user) holds nothing: the
   * safe answer is the narrow one.
   */
  protected async callerHolds(
    projectId: number,
    permission: string,
    user?: UserAccountToken,
  ): Promise<boolean> {
    if (!user) return false;
    return this.ranks.can(
      await this.projectSecurity.organizationIdOf(projectId),
      permission,
      user,
    );
  }
}
