import { $audit } from "alepha/api/audits";

/**
 * Audit types owned by `@lore/plan-requirements`: personas, use cases, and
 * requirements (#E153).
 */
export class PlanRequirementsAudits {
  /**
   * A persona of Plan's Requirements (#E153), addressed by its number.
   */
  readonly persona = $audit({
    type: "persona",
    scope: "project",
    description: "Persona lifecycle, and sign-in tickets minted (#Q4599)",
    actions: ["create", "update", "delete", "comment", "signin"],
    coalesce: { actions: ["update"], window: "5m" },
  });

  /**
   * A use case of Plan's Requirements (#E153). `cover` and `uncover` are an
   * epic starting or stopping to cover it; `validate` is a validation answer.
   */
  readonly usecase = $audit({
    type: "usecase",
    scope: "project",
    description: "Use case lifecycle",
    actions: [
      "create",
      "update",
      "delete",
      "comment",
      "cover",
      "uncover",
      "validate",
    ],
    coalesce: { actions: ["update"], window: "5m" },
  });

  /**
   * A requirement of Plan's Requirements (#E153). `release` is a target
   * release change; `verify` a criterion linked to it.
   */
  readonly requirement = $audit({
    type: "requirement",
    scope: "project",
    description: "Requirement lifecycle",
    actions: ["create", "update", "delete", "release", "verify"],
    coalesce: { actions: ["update"], window: "5m" },
  });
}
