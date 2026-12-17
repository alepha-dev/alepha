import { ProjectDeletionService } from "@lore/core/api";
import { $inject } from "alepha";

import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * Build's step of a project deletion (#E162, #E219): deletes every hosted
 * git repository on disk and in the database before the project row is
 * removed so the restrictive foreign key on `code_repositories.projectId`
 * never trips.
 */
export class BuildProjectDeletion {
  protected readonly deletion = $inject(ProjectDeletionService);
  protected readonly repositories = $inject(GitRepositoryService);

  constructor() {
    this.deletion.registerStep({
      order: 25,
      before: true,
      run: async (projectId) => {
        await this.repositories.deleteAll(projectId);
      },
    });
  }
}
