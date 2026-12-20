import { type Infer, z } from "alepha";

/**
 * Agent selector accepted by `ChatAssistantController` (#E236, #Q5597):
 * a registered built-in bot's handle (`job`, or another job-mode bot,
 * #E240) or a project bot's UUID (omitted for the built-in `lore`). An
 * unregistered handle lists nothing and starts nothing.
 */
export const assistantAgentIdSchema = z.union([
  z.uuid(),
  z.text({ maxLength: 32 }).regex(/^[a-z0-9-]{2,32}$/),
]);

export type AssistantAgentId = Infer<typeof assistantAgentIdSchema>;
