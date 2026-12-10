import { LoreAudits } from "@lore/core/api";
import { $hook, $inject } from "alepha";

/**
 * Legacy `ai:call:decided` bridge to `LoreAudits.assistant` (#Q3210, #Q4896).
 * Removed with Alepha AI in #Q4899.
 */
export class LoreAiAudits {
  protected readonly audits = $inject(LoreAudits);

  public get assistant() {
    return this.audits.assistant;
  }

  protected readonly onDecided = $hook({
    on: "ai:call:decided",
    handler: async (event) => {
      const projectId = this.projectOf(event.input);
      await this.audits.assistant.logSuccess(event.decision, {
        userId: event.userId,
        ...(projectId === undefined ? {} : this.audits.scope(projectId)),
        resourceType: "tool",
        resourceId: event.name,
        description: event.name,
        metadata: {
          conversationId: event.conversationId,
          callId: event.callId,
          fields: Object.keys(event.input),
        },
      });
    },
  });

  /**
   * The project a call names: every Lore tool takes `project` (its id).
   */
  protected projectOf(input: Record<string, unknown>): number | undefined {
    const id = input.project;
    return typeof id === "number" && Number.isInteger(id) ? id : undefined;
  }
}
