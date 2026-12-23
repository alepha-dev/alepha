import { $audit, type CreateAudit } from "alepha/api/audits";
import type { UserAccountToken } from "alepha/security";

import { auditActor, auditResource, auditScope } from "../auditHelpers.ts";

/**
 * Core domain events Lore records in the audit log.
 *
 * Feature packages declare their own `$audit` primitives locally (`PlanAudits`,
 * `RememberAudits`, `BuildAudits`, `ShipAudits`, `PlanRequirementsAudits`, `ChatAudits`),
 * each tagging project-layer types with `scope: "project"` so the project
 * Activity page discovers them via
 * `AuditService.getDistinctActions({ scope: "project" })`.
 *
 * Core keeps `project`, `member`, `machine`, `account`, `host` (legacy 730d
 * retention), `github` (shared between `@lore/core` and `@lore/ship`) and
 * `report` (what an admin did about reported content).
 *
 * ## Retention
 *
 * Everything here inherits the global default (`auditOptions.retentionDays`,
 * 90 days, admin-tunable at runtime) unless a longer finite `retentionDays` is
 * set for credential/infrastructure events. Never set `retentionDays: 0` on a
 * project-layer type.
 */
export class LoreAudits {
  /**
   * Project lifecycle. `create` and `delete` are app-layer events; `update`,
   * `capability`, `archive`, `unarchive`, and `merge` are scoped to the
   * project.
   */
  readonly project = $audit({
    type: "project",
    scope: "project",
    description: "Project lifecycle",
    actions: [
      "create",
      "update",
      "delete",
      "capability",
      "archive",
      "unarchive",
      // Another project merged into this one (#Q2783).
      "merge",
    ],
    coalesce: { actions: ["update"], window: "5m" },
  });

  /**
   * Project membership: `join`, `leave`, `rank`, and ownership `transfer`.
   */
  readonly member = $audit({
    type: "member",
    scope: "project",
    description: "Project membership",
    actions: ["join", "leave", "rank", "transfer"],
  });

  /**
   * Legacy host credentials (730-day retention). Kept in core so its retention
   * policy stays registered without pulling `@lore/ship`.
   */
  readonly host = $audit({
    type: "host",
    scope: "project",
    description: "Deploy destinations and their credentials",
    actions: [
      "create",
      "update",
      "rotate",
      "delete",
      "attach",
      "detach",
      // A host changing home project, by its managers or by the admin
      // (#Q3280).
      "move",
      "assign",
      // A host renamed by the instance admin, as moderation (#Q3664).
      "rename",
    ],
    retentionDays: 730,
  });

  /**
   * A machine (#E205): enrolling, renaming, configuring, upgrading, lending
   * and deleting a computer running Bay.
   */
  readonly machine = $audit({
    type: "machine",
    scope: "project",
    description: "Machines running Bay, their configuration and loans",
    actions: [
      "create",
      "update",
      "enrol",
      "configure",
      "upgrade",
      "restart",
      "scale",
      "delete",
      "attach",
      "detach",
    ],
    retentionDays: 730,
  });

  /**
   * An account is a credential (#E206): a Cloudflare token, a Claude
   * subscription. Kept 730 days, scoped to the project it happened in.
   */
  readonly account = $audit({
    type: "account",
    scope: "project",
    description: "External provider accounts and their credentials",
    actions: [
      "create",
      "update",
      "rotate",
      "revoke",
      "delete",
      "lend",
      "unlend",
      "move",
    ],
    retentionDays: 730,
  });

  /**
   * The GitHub integration (epic #E177). `create`, `rotate` and `remove` are
   * app-layer (#Q4360); project connections and workflow actions are scoped to
   * the project. Kept in core because both `@lore/core` and `@lore/ship`'s
   * `WorkflowService` log under it.
   */
  readonly github = $audit({
    type: "github",
    scope: "project",
    description: "The GitHub App and the repositories projects connect",
    // `dispatch`, `rerun` and `cancel` are a workflow's (#Q4366).
    actions: [
      "create",
      "rotate",
      "remove",
      "connect",
      "disconnect",
      "dispatch",
      "rerun",
      "cancel",
    ],
    retentionDays: 730,
  });

  /**
   * What an admin did about reported content (#Q6165). An app-layer event,
   * out of the project's own activity: moderation is the instance's.
   */
  readonly report = $audit({
    type: "report",
    description: "Reported content removed or dismissed",
    actions: ["remove", "dismiss"],
    retentionDays: 730,
  });

  resource(
    kind: string,
    value: { projectId: number; shortId: number; title: string },
    user: UserAccountToken | undefined,
    metadata?: Record<string, unknown>,
  ): Omit<CreateAudit, "type" | "action"> {
    return auditResource(kind, value, user, metadata);
  }

  actor(user: UserAccountToken | undefined): {
    userId?: string;
    userEmail?: string;
    userRealm?: string;
  } {
    return auditActor(user);
  }

  scope(projectId: number): { scopeType: string; scopeId: string } {
    return auditScope(projectId);
  }
}
