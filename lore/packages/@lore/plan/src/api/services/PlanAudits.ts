import { $audit } from "alepha/api/audits";

/**
 * Audit types owned by `@lore/plan`: quests, epics, releases, and feedback.
 *
 * Every declaration carries `scope: "project"` as discovery metadata so the
 * project Activity page's filters pick them up via
 * `AuditService.getDistinctActions({ scope: "project" })`.
 */
export class PlanAudits {
  /**
   * Quest lifecycle, which is most of what happens in a project.
   *
   * `update` carries the changed field names in `metadata.fields` and folds
   * bursts over five minutes. The lifecycle verbs each happen once and are
   * each a distinct fact.
   */
  readonly quest = $audit({
    type: "quest",
    scope: "project",
    description: "Quest lifecycle",
    actions: [
      "create",
      "update",
      "delete",
      "accept",
      "assign",
      "unassign",
      "complete",
      "reopen",
      "shelve",
      "unshelve",
      "hold",
      "unhold",
      // A quest marked draft or ready by hand (#E178).
      "draft",
      "ready",
      "comment",
      "attachment",
      "commit",
      "pull_request",
      // Marked landed by hand (#Q5099): its work reached the default branch.
      "landed",
      // Quest Flow review transitions (#E241, #Q5712).
      "review_requested",
      "approved",
      "changes_requested",
    ],
    coalesce: { actions: ["update"], window: "5m" },
  });

  readonly epic = $audit({
    type: "epic",
    scope: "project",
    description: "Epic lifecycle",
    // `review` and `answer` are epic reviews (#E121): one row per filed
    // review and one per answer, waive or overturn. Neither coalesces.
    // `pull_request` is one recorded on the epic (#Q3707).
    actions: [
      "create",
      "update",
      "delete",
      "status",
      "attach",
      "detach",
      "review",
      "answer",
      "pull_request",
    ],
    coalesce: { actions: ["update"], window: "5m" },
  });

  /**
   * Publishing is one-way and freezes the record. `reopen` is no longer
   * written (#Q3836) but stays listed so historical rows still read.
   */
  readonly release = $audit({
    type: "release",
    scope: "project",
    description: "Release lifecycle",
    actions: [
      "create",
      "update",
      "delete",
      "publish",
      "reopen",
      "default",
      "undefault",
      // A release put back to draft or opened (#Q6382), by hand or, with
      // `reason: "default"`, as it became the default.
      "draft",
      "open",
    ],
    coalesce: { actions: ["update"], window: "5m" },
  });

  /**
   * `accept` and `reject` are triage decisions, which are the owner's
   * judgement rather than a data change.
   */
  readonly feedback = $audit({
    type: "feedback",
    scope: "project",
    description: "Feedback lifecycle and triage",
    // `submit-elsewhere` is a feedback filed from this project's room into
    // another project (#Q3971), on the room project's record.
    actions: [
      "create",
      "accept",
      "reject",
      "trust",
      "comment",
      "submit-elsewhere",
      // A reporter trusted, or their trust withdrawn, in the project (#Q4725).
      "trust-reporter",
      "untrust-reporter",
      // A feedback reporter invited to join the project (#Q5567).
      "invite-reporter",
    ],
  });
}
