import { $audit } from "alepha/api/audits";

/**
 * Audit types owned by `@lore/build`: git repository pushes and branch deletes.
 */
export class BuildAudits {
  /**
   * A push to one of the project's git repositories (#Q3945, #E219), by the
   * pusher, `resourceId` the repository's slug. `metadata` carries the refs,
   * the commit count and the quests the push recorded commits on. A
   * `lore code import` writes one per slice, so pushes coalesce. A branch
   * deleted from the code browser is `delete-branch`, the branch and the sha
   * it pointed at in `metadata`.
   */
  readonly code = $audit({
    type: "code",
    scope: "project",
    description:
      "Pushes to the project's git repositories, and branches deleted",
    actions: ["push", "delete-branch", "skip-verify"],
    coalesce: { actions: ["push"], window: "5m" },
  });

  /**
   * Lore CI pipeline definitions, secrets, and run operations (#E231, #Q5506).
   */
  readonly ci = $audit({
    type: "ci",
    scope: "project",
    description: "CI pipelines, secrets, and run operations",
    retentionDays: 730,
    actions: [
      "pipeline-create",
      "pipeline-update",
      "pipeline-delete",
      "secret-set",
      "secret-delete",
      "dispatch",
      "cancel",
      "rerun",
    ],
  });
}
