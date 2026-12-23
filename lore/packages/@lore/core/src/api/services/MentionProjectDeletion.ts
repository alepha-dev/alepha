import { $inject } from "alepha";

import { MentionEvents } from "./MentionEvents.ts";
import { ProjectDeletionService } from "./ProjectDeletionService.ts";

/**
 * The mentions' step of a project deletion (#Q6220). A project delete is a
 * SOFT delete, so its events do not cascade, and its inbox messages belong to
 * their readers: both would keep the text of its comments and chat messages.
 *
 * Before the row goes: a forced delete does cascade to the events.
 */
export class MentionProjectDeletion {
  protected readonly deletion = $inject(ProjectDeletionService);
  protected readonly mentions = $inject(MentionEvents);

  constructor() {
    this.deletion.registerStep({
      order: 24,
      before: true,
      run: async (projectId) => this.mentions.forgetProject(projectId),
    });
  }
}
