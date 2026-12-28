import { $audit } from "alepha/api/audits";

/**
 * Audit types owned by `@lore/ship`: apps, sigils, and uptime monitors.
 */
export class ShipAudits {
  /**
   * An app instance is a deploy target, which is why it is audited at all.
   */
  readonly app = $audit({
    type: "app",
    scope: "project",
    description: "App instances and their deploy targets",
    // `destroy` is not `delete`: `delete` removes the Lore row and touches
    // nothing in anybody's cloud account; `destroy` removes the deployed
    // resources. `deploy` is somebody shipping to the copy (#Q3013). `move`
    // is an app changing project, written in both (#Q6238).
    actions: ["create", "update", "delete", "destroy", "deploy", "move"],
    coalesce: { actions: ["update"], window: "5m" },
  });

  /**
   * A sigil is a credential: its token is what an enrolled app authenticates
   * with, so it carries a 730-day retention window.
   */
  readonly sigil = $audit({
    type: "sigil",
    scope: "project",
    description: "App enrolment credentials",
    actions: ["create", "rotate", "delete"],
    retentionDays: 730,
  });

  /**
   * An uptime monitor going down or recovering (#Q3596), written on a
   * confirmed transition only.
   */
  readonly monitor = $audit({
    type: "monitor",
    scope: "project",
    description: "Uptime monitors going down and recovering",
    actions: ["down", "up"],
  });
}
