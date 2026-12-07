import { $inject, Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";

import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Who in a project holds a permission (#Q4760): the members a live feed
 * frame about that project may be sent to. One read of the membership rows,
 * then one rank lookup per distinct rank, as chat's audience reads it.
 */
export class ProjectAudience {
  protected readonly alepha = $inject(Alepha);
  protected readonly security = $inject(ProjectSecurityService);

  public async holders(
    projectId: number,
    permission: string,
  ): Promise<string[]> {
    const organizationId = await this.security.organizationIdOf(projectId);
    const members = await this.security.members.findMany({
      where: { organizationId: { eq: organizationId } },
      columns: ["userId", "rank"],
    });
    const ranks = this.alepha.inject(RankService);
    const grants = new Map<string, boolean>();
    const holders: string[] = [];
    for (const member of members) {
      const rank = member.rank ?? "member";
      let holds = grants.get(rank);
      if (holds === undefined) {
        const permissions =
          (await ranks.permissionsOf(organizationId, rank)) ?? [];
        holds = ranks.grants(permissions, permission);
        grants.set(rank, holds);
      }
      if (holds) {
        holders.push(member.userId);
      }
    }
    return holders;
  }
}
