import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { accountProjects } from "../entities/accountProjects.ts";
import { ProjectDeletionService } from "./ProjectDeletionService.ts";

/**
 * The accounts' step of a project deletion (#E206): a deleted project lets
 * go of the accounts lent to it. A project delete is a SOFT delete, so no
 * foreign key cascades and its loans would keep it among an account's
 * projects; they go before the project is marked deleted. The accounts it
 * is the home of refuse the deletion instead (`AccountHomeGuards`); a
 * revoked one, which does not, loses its home row with the rest, since no
 * use reads a revoked account's rows.
 */
export class AccountProjectDeletion {
  protected readonly deletion = $inject(ProjectDeletionService);
  protected readonly links = $repository(accountProjects);

  constructor() {
    this.deletion.registerStep({
      order: 22,
      before: true,
      run: async (projectId) => {
        await this.links.deleteMany({ projectId: { eq: projectId } });
      },
    });
  }
}
