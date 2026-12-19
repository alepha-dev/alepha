import { FileAccessRegistry } from "@lore/core/api";
import { comments } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { DeployBuckets } from "./DeployBuckets.ts";
import { ProjectErrorThread } from "./ProjectErrorThread.ts";

/**
 * Who may read Ship's attachment buckets, registered on core's
 * `FileAccessRegistry` (#Q5719): any project member with `error:read` may read
 * files attached to comments on that project's errors.
 */
export class DeployFileAccess {
  protected readonly registry = $inject(FileAccessRegistry);
  protected readonly comments = $repository(comments);

  constructor() {
    this.registry.register(
      DeployBuckets.ERROR_ATTACHMENT_BUCKET,
      async (fileId) => {
        const [comment] = await this.comments.findMany({
          where: {
            subjectType: { eq: ProjectErrorThread.SUBJECT },
            attachments: { like: `%"${fileId}"%` },
          },
          columns: ["projectId"],
          limit: 1,
        });
        return comment
          ? { projectId: comment.projectId, permission: "error:read" }
          : undefined;
      },
    );
  }
}
