import { $inject } from "alepha";
import { organizationMembers } from "alepha/api/organizations";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { ProjectPermissions } from "../security/ProjectPermissions.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Whether a person may read the machines, and so the jobs, of a project
 * (#Q4968): `machine:read` in its rank, as a member or as an admin who
 * bypasses membership. What a job list or an error's job link asks before
 * it names a job.
 */
export class MachineReadAccess {
  protected readonly members = $repository(organizationMembers);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly permissions = $inject(ProjectPermissions);

  /**
   * Whether `user` holds `machine:read` in the project.
   */
  public async canRead(
    projectId: number,
    user: UserAccountToken,
  ): Promise<boolean> {
    const organizationId =
      await this.projectSecurity.organizationIdOf(projectId);
    const member = await this.members.findOne({
      where: {
        organizationId: { eq: organizationId },
        userId: { eq: user.id },
      },
    });
    if (!member && !this.projectSecurity.bypassesMembership(user)) {
      return false;
    }
    const { permissions } = await this.permissions.of(
      projectId,
      user,
      member ?? undefined,
    );
    return permissions.includes("machine:read");
  }
}
