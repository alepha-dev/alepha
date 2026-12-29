import {
  agentRunPendingSchema,
  storedCardSchema,
  TRACE_STEP_KINDS,
  traceStepCardSchema,
} from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { chatMessageWakeSchema } from "../schemas/chatMessageWakeSchema.ts";
import { chatRooms } from "./chatRooms.ts";

/**
 * One message of a room (#E161, #Q3926).
 *
 * Written by a member (`authorId`) or by an agent (`agent`, the handle it was
 * mentioned by, `lore` or `jarvis`, and `agentId` for a project's own).
 *
 * A deleted message keeps its row and loses its body, so the conversation
 * does not shift and a reply still has something to point at. The id is a
 * UUIDv7, ordered by time: the list pages backwards by it, and a member's
 * read state is the newest id they read.
 */
export const chatMessages = $entity({
  name: "chat_messages",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    roomId: db.ref(z.uuid(), () => chatRooms.cols.id, {
      onDelete: "cascade",
    }),
    authorId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    agent: z.text({ maxLength: 40 }).optional(),
    /**
     * The project's `bots` row that wrote it (#Q4196), none for
     * `@lore`. Its name and sprite are read from that row, so a rename shows
     * on past answers too. No foreign key: an agent is soft-deleted.
     */
    agentId: z.uuid().optional(),
    /**
     * Markdown, capped by {@link chatMessageBodySchema}. Empty once deleted.
     */
    body: z.text({ size: "rich" }),
    /**
     * The `#Q12`, `[[#F7]]` references the body names, parsed at write in
     * the grammar `ResourceLinkService` reads (`Q12`, `F7`). Kept on the
     * message, never in core's link graph: a backlink from a quest to a
     * private room's message would show it to every reader of the quest.
     */
    references: db.default(z.array(z.text({ maxLength: 20 })), []),
    editedAt: z.datetime().optional(),
    /**
     * Intentionally a plain nullable timestamp rather than `db.deletedAt()`:
     * deleted message tombstones remain first-class visible rows in rooms, so
     * reads include them by default instead of requiring `{ force: true }` on
     * almost every query.
     */
    deletedAt: z.datetime().optional(),
    /**
     * The files the message carries (#Q3939), in the `chat-attachments`
     * bucket. No column default: one on SQLite is a table rebuild.
     */
    attachments: z.array(z.uuid()).optional(),
    /**
     * The `host_jobs.id` backing a `Job` Agent Session turn (#Q5722),
     * indexed so `JobSessionService.roomIdsForJobs` resolves both current and
     * earlier jobs in a resumed session without reading `agentRun` JSONB blobs.
     * Soft reference (no foreign key), matching `chat_rooms.hostJobId`.
     */
    hostJobId: z.uuid().optional(),
    /**
     * An agent's answer while and after it runs (#Q3930, #Q4893): whose run it
     * is, the backing `host_jobs.id`, the live tool trace, and any write
     * paused behind a confirmation card.
     */
    agentRun: z
      .object({
        status: z.enum(["running", "paused", "done", "failed"]),
        mentionerId: z.uuid(),
        /**
         * The `host_jobs.id` backing this turn (#Q4893), so failed runs link
         * directly to the job.
         */
        jobId: z.uuid().optional(),
        callId: z.text().optional(),
        tool: z.text().optional(),
        input: z.record(z.text(), z.any()).optional(),
        /**
         * Turn start and end timestamps for the live elapsed timer and total
         * duration (#E223, #F1611).
         */
        startedAt: z.datetime().optional(),
        finishedAt: z.datetime().optional(),
        /**
         * How much of the body, in characters, a personal conversation's
         * turn had written when the member's decision resumed it (#Q5914).
         */
        resumedAt: z.integer().min(0).optional(),
        /**
         * How far into its job's log the body goes, while the turn runs
         * (#Q5996). The session's `logOffset` is what was read, ahead of the
         * body between two flushes: a replica with nothing in memory reads
         * again from here. `blank` is the space the text ended with, which
         * the body does not keep.
         */
        logged: z
          .object({
            jobId: z.uuid(),
            offset: z.integer().min(0),
            blank: z.text({ trim: false }).optional(),
          })
          .optional(),
        /**
         * What the answer waits on a person for (#E245, #Q5764): a job's
         * question through the `ask` tool, kept once answered.
         */
        pending: agentRunPendingSchema.optional(),
        /**
         * The questions of the same run answered before `pending` was
         * asked, oldest first, so their cards stay (#Q5764).
         */
        asked: z.array(agentRunPendingSchema).max(20).optional(),
        /**
         * The tools the run used, in order: the answer's trace line.
         */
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
               * The step's typed card payload (#E245, #Q5774), under its
               * own 64 KB budget per message (`TraceStepCards`).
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
               * until its task ends, whatever the agent does meanwhile.
               */
              background: z.boolean().optional(),
            }),
          )
          .optional(),
        /**
         * When a job's agent had ended its turn and only waited on what it
         * ran in the background (#Q6540), oldest first. One with no `to`: it
         * waits now.
         */
        waits: z
          .array(z.object({ from: z.datetime(), to: z.datetime().optional() }))
          .optional(),
      })
      .optional(),
    /**
     * The key the sender's page chose for this message (#Q5199), the same
     * on every retry of it: a send whose answer was lost on the network
     * and is sent again finds the stored message instead of writing a
     * second one. Unique per room and author; none for an agent's answer or
     * an older client's send.
     */
    idempotencyKey: z.text({ maxLength: 64 }).optional(),
    /**
     * The wake this message was posted for (#Q5803): Lore started the turn on
     * the member's behalf, as the bot asked. Drawn as a "Woken" row.
     */
    wake: chatMessageWakeSchema.optional(),
    /**
     * The message of the same room this one replies to (#Q5991). A link,
     * never a copy of its text, so the quoted line follows an edit or a
     * deletion. No foreign key: a deleted message keeps its row, and an
     * added one on SQLite is a table rebuild.
     */
    replyToId: z.uuid().optional(),
    /**
     * Whether the reply pinged who wrote that message: an edit rewrites the
     * message's mentions from its text, and keeps this one.
     */
    replyPing: z.boolean().optional(),
    /**
     * The cards a bot showed with this answer (#E249), through `card_show`:
     * a top-level column, never inside `agentRun`, which `ChatHostSessions`
     * rewrites from the stream on every turn update. Blocks are stored as
     * loose records and narrowed on read (`CardFormat.narrow`). No column
     * default: an `ADD COLUMN`.
     */
    cards: z.array(storedCardSchema).optional(),
  }),
  indexes: [
    { columns: ["roomId", "id"] },
    { columns: ["authorId"] },
    { columns: ["hostJobId"] },
    { columns: ["roomId", "authorId", "idempotencyKey"], unique: true },
  ],
});

export type ChatMessage = Infer<typeof chatMessages.schema>;
