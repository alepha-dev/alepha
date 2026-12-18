import { type Infer, z } from "alepha";

/**
 * Agent selector accepted by `ChatAssistantController` (#E236, #Q5597):
 * either the built-in `"job"` worker bot or a project chat agent's UUID
 * (omitted for the built-in `"lore"` bot).
 */
export const assistantAgentIdSchema = z.union([z.literal("job"), z.uuid()]);

export type AssistantAgentId = Infer<typeof assistantAgentIdSchema>;
