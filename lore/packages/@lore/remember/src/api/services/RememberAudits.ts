import { $audit } from "alepha/api/audits";

/**
 * Audit types owned by `@lore/remember`: folios.
 */
export class RememberAudits {
  /**
   * `revert` is here and `read` is not: folios keep their own revision list,
   * and what the feed adds is that somebody moved the folio backwards.
   */
  readonly folio = $audit({
    type: "folio",
    scope: "project",
    description: "Folio lifecycle",
    // `restore` brings a deleted folio back (#Q3698).
    actions: ["create", "update", "delete", "revert", "move", "restore"],
    coalesce: { actions: ["update"], window: "5m" },
  });
}
