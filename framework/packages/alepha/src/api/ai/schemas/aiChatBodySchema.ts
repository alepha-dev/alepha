import { type Infer, z } from "alepha";

import { aiPageContextSchema } from "./aiPageContextSchema.ts";

/**
 * One new turn: the user's message, in a new conversation or an existing
 * one, with the page it was typed on.
 */
export const aiChatBodySchema = z.object({
  conversationId: z.uuid().optional(),
  message: z.text({ size: "rich", minLength: 1 }),
  context: aiPageContextSchema.optional(),
  /**
   * The `$ai` to talk to, by name, when the app declares more than one.
   */
  assistant: z.text({ maxLength: 64 }).optional(),
  /**
   * A persona of the assistant the app defines (an agent, by id), which the
   * server resolves into the turn's model, instructions and tools in
   * `AiController.overrides`. A name, never the overrides themselves: the
   * server reads the persona and checks who may use it. Ignored unless the
   * app's controller resolves it.
   */
  persona: z.text({ maxLength: 64 }).optional(),
  /**
   * What the conversation belongs to in the app (a project's id, say),
   * recorded on the conversation its first turn creates, so the history
   * can list one scope's conversations. The caller's own label by default;
   * an app that knows the scope on the server sets it in
   * `AiController.scopeOf` instead.
   */
  scope: z.text({ maxLength: 128 }).optional(),
});

export type AiChatBody = Infer<typeof aiChatBodySchema>;
