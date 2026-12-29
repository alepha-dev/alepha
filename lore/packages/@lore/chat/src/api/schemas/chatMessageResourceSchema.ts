import {
  agentRunPendingSchema,
  storedCardSchema,
  TRACE_STEP_KINDS,
  traceStepCardSchema,
} from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { chatMessageWakeSchema } from "./chatMessageWakeSchema.ts";
import { chatReplyTargetSchema } from "./chatReplyTargetSchema.ts";

/**
 * A message as a reader sees it (#E161, #Q3926). A deleted one keeps its id,
 * author and time, and loses its body and mentions.
 */
export const chatMessageResourceSchema = z.object({
  id: z.uuid(),
  roomId: z.uuid(),
  createdAt: z.datetime(),
  authorId: z.uuid().optional(),
  agent: z.text().optional(),
  /**
   * The project's agent that wrote it (#E170), none for `@lore`.
   */
  agentId: z.uuid().optional(),
  /**
   * That agent's current name and sprite (#Q4198, #Q5811), read from its
   * row by `agentId`: a renamed or deleted agent's past answers show them
   * too.
   */
  agentName: z.text().optional(),
  agentSprite: z.text().optional(),
  body: z.text({ size: "rich" }),
  /**
   * The key its author's composer sent it with (#Q5199), so the tab that
   * sent it can tell its pending copy from the stored message (#Q5320).
   */
  idempotencyKey: z.text({ maxLength: 64 }).optional(),
  /**
   * Posted by Lore to wake the session (#Q5803), not typed by the member.
   */
  wake: chatMessageWakeSchema.optional(),
  /**
   * The message it replies to (#Q5991), as it reads now.
   */
  replyTo: chatReplyTargetSchema.optional(),
  editedAt: z.datetime().optional(),
  deletedAt: z.datetime().optional(),
  /**
   * The members the message mentions, by id.
   */
  mentions: z.array(z.uuid()),
  /**
   * The resources it names, `Q12`, `E3`, `F7`.
   */
  references: z.array(z.text()),
  /**
   * Each emoji under the message, with who reacted, oldest first (#Q3939).
   */
  reactions: z.array(z.object({ emoji: z.text(), userIds: z.array(z.uuid()) })),
  /**
   * The files it carries (#Q3939), served by `/api/files/:id` to whoever
   * may read the room.
   */
  /**
   * An agent's answer: running, paused on a write its mentioner decides,
   * done or failed (#Q3930).
   */
  agentRun: z
    .object({
      status: z.enum(["running", "paused", "done", "failed"]),
      mentionerId: z.uuid(),
      jobId: z.uuid().optional(),
      tool: z.text().optional(),
      input: z.record(z.text(), z.any()).optional(),
      startedAt: z.datetime().optional(),
      finishedAt: z.datetime().optional(),
      /**
       * What the answer waits on a person for (#E245, #Q5764): a job's
       * question through the `ask` tool, kept once answered.
       */
      pending: agentRunPendingSchema.optional(),
      asked: z.array(agentRunPendingSchema).optional(),
      tools: z
        .array(
          z.object({
            id: z.text({ maxLength: 64 }).optional(),
            name: z.text(),
            state: z.enum(["running", "done", "failed"]),
            /**
             * What a write that ran wrote, as a reference (#Q4611).
             */
            summary: z.text({ maxLength: 500 }).optional(),
            kind: z.enum(TRACE_STEP_KINDS).optional(),
            target: z.text({ maxLength: 200 }).optional(),
            startedAt: z.datetime().optional(),
            durationMs: z.integer().min(0).optional(),
            preview: z.text({ maxLength: 1000 }).optional(),
            previewTruncated: z.boolean().optional(),
            /**
             * The step's typed card payload (#E245, #Q5774).
             */
            card: traceStepCardSchema.optional(),
            /**
             * Where the step falls in the answer's text, in characters
             * (a Job session's and a personal conversation's, so the page
             * draws text and steps in the order they came). Absent on a
             * room's answer and on an older one.
             */
            at: z.integer().min(0).optional(),
            /**
             * The place in `cards` of the card this `card_show` call stored
             * (#Q5914). Absent on an older answer's.
             */
            cardIndex: z.integer().min(0).optional(),
            /**
             * Its command runs in the background (#Q6540): the step runs
             * until its task ends.
             */
            background: z.boolean().optional(),
          }),
        )
        .optional(),
      /**
       * When the agent only waited on what it ran in the background
       * (#Q6540), oldest first. One with no `to`: it waits now.
       */
      waits: z
        .array(z.object({ from: z.datetime(), to: z.datetime().optional() }))
        .optional(),
    })
    .optional(),
  /**
   * The cards a bot showed with its answer (#E249), as stored: a reader
   * narrows each with `CardFormat.narrow`.
   */
  cards: z.array(storedCardSchema).optional(),
  /**
   * Those cards as plain text (`CardText.all`), for what draws no card: the
   * CLI and MCP clients.
   */
  cardsText: z.text({ size: "rich" }).optional(),
  attachments: z.array(
    z.object({
      id: z.uuid(),
      name: z.text(),
      mimeType: z.text(),
      size: z.number(),
      url: z.text(),
    }),
  ),
});

export type ChatMessageResource = Infer<typeof chatMessageResourceSchema>;
