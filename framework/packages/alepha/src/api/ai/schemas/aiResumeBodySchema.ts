import { type Infer, z } from "alepha";

import { aiPageContextSchema } from "./aiPageContextSchema.ts";

/**
 * The answer to a pause: a `decision` on a confirmation, or a client tool's
 * `result`, exactly one of the two. Only the call id travels with a
 * decision, never the input: an approval runs the input stored with the
 * pause.
 *
 * One object with two optional keys rather than a union, because an `$sse`
 * body is an object schema; `AiChatService.toResume` enforces the "exactly
 * one".
 *
 * `context` is the page the user answers from, as a chat carries it: the
 * assistant's `allow` reads it, so the tools offered on the resume are the
 * ones the paused turn offered. Client-supplied, never a security input.
 */
export const aiResumeBodySchema = z.object({
  callId: z.text({ maxLength: 128 }),
  decision: z.enum(["approve", "deny"]).optional(),
  result: z.any().optional(),
  context: aiPageContextSchema.optional(),
  /**
   * The `$ai` the paused turn talked to, by name, when the app declares
   * more than one.
   */
  assistant: z.text({ maxLength: 64 }).optional(),
  /**
   * A persona of the assistant the app defines (an agent, by id), the paused
   * turn talked to, which the server resolves into the turn's model, instructions and tools in
   * `AiController.overrides`. A name, never the overrides themselves: the
   * server reads the persona and checks who may use it. Ignored unless the
   * app's controller resolves it.
   */
  persona: z.text({ maxLength: 64 }).optional(),
});

export type AiResumeBody = Infer<typeof aiResumeBodySchema>;
