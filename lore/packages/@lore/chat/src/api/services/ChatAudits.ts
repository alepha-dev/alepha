import { $audit } from "alepha/api/audits";

/**
 * Audit types owned by `@lore/chat`: assistant confirmation decisions.
 */
export class ChatAudits {
  /**
   * A member's answer to a chat agent's confirmation card (#Q3210, #Q4896):
   * approve or deny, recorded under the user and scoped to the project.
   */
  readonly assistant = $audit({
    type: "assistant",
    scope: "project",
    description: "A member's answer to an assistant's confirmation card",
    actions: ["approve", "deny"],
  });
}
