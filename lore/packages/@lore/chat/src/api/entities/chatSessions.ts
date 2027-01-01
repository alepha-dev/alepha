import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { chatKeptWorkSchema } from "../schemas/chatKeptWorkSchema.ts";
import { chatRooms } from "./chatRooms.ts";

/**
 * Persistent host-backed chat session (#E202, #Q4893): one row per
 * `(roomId, userId, agentKey)`, mapping a member's conversation with an agent
 * in a room to a resumable Claude Code or Copilot CLI session on an Agent host.
 *
 * Leaf table (no children): `chat_sessions` owns the `sessionId` UUID, its
 * isolated workspace (`chat-<sessionId>`), the currently running `jobId` (null
 * while idle between turns), the in-flight `activeAnswerId`, the last room
 * message seen (`lastMessageId` for #Q4895 deltas), the consumed stdout byte
 * offset (`logOffset`), and pending `job-message` state for async fallback to
 * `--resume` when Bay rejects a turn on a finishing job.
 */
export const chatSessions = $entity({
  name: "chat_sessions",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: z.integer(),
    roomId: db.ref(z.uuid(), () => chatRooms.cols.id, {
      onDelete: "cascade",
    }),
    userId: db.ref(z.uuid(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * `"lore"` for the built-in agent, or `bots.id` for a project agent.
     */
    agentKey: z.text({ maxLength: 64 }),
    /**
     * UUID handed to Bay as `--session-id` / `--resume` (or ACP `session/load`).
     */
    sessionId: z.uuid(),
    /**
     * True once at least one job was launched with `sessionId`, so later turns
     * resume it instead of starting fresh, unless that job never opened the
     * conversation (`ChatSessionResume`, #Q6322).
     */
    started: db.default(z.boolean(), false),
    /**
     * The machine that owns `sessionId` on disk (#Q4968: a machine id since
     * the Go Bay's hosts went); changing machines resets the session. No
     * foreign key.
     */
    hostId: z.uuid(),
    /**
     * Unused: `hostId` holds the machine (#Q4968). Kept so the table is not
     * rebuilt on SQLite.
     */
    machineId: z.uuid().optional(),
    /**
     * The agent CLI (`claude` or `copilot`); changing CLIs resets the session.
     */
    agentCli: z.text({ maxLength: 32 }),
    /**
     * Isolated Bay workspace (`chat-<sessionId>` by default; preserved for
     * prompt-run continuations in #Q4900).
     */
    workspace: z.text({ maxLength: 64 }),
    /**
     * Currently live `host_jobs.id`, absent when idle between turns.
     */
    jobId: z.uuid().optional(),
    /**
     * Currently active in-flight answer `chat_messages.id`, absent between turns.
     */
    activeAnswerId: z.uuid().optional(),
    /**
     * Last room `chat_messages.id` included in a turn prompt (#Q4895).
     */
    lastMessageId: z.uuid().optional(),
    /**
     * Bytes of stdout already consumed from `jobId`.
     */
    logOffset: db.default(z.integer(), 0),
    /**
     * Command id of an in-flight `job-message` sent to `jobId`, used to match
     * async finishing-job refusals on `host:command:progressed`.
     */
    pendingCommandId: z.uuid().optional(),
    /**
     * Turn prompt held until the `job-message` succeeds or falls back to `--resume`.
     */
    pendingMessage: z.text({ size: "rich" }).optional(),
    lastSpokeAt: z.datetime().optional(),
    /**
     * Last model reported by the CLI for this session (#E223, #Q5417).
     */
    model: z.text({ maxLength: 128 }).optional(),
    /**
     * Per-conversation model override set from the composer (#E223, #Q5417).
     */
    modelOverride: z.text({ maxLength: 128 }).optional(),
    /**
     * The machine the member picked for this session, over the bot's own and
     * the project's default (#Q6746): every turn resolves to it. Absent when
     * none was picked, and `hostId` alone cannot say so.
     */
    hostOverride: z.uuid().optional(),
    /**
     * The agent the member picked with a model of that machine (#Q6842), over
     * the bot's own: it runs on the machine's own sign-in, and every turn
     * resolves to it. Set with `hostOverride` only. Absent when the session
     * runs its bot's agent, which `agentCli` alone cannot say.
     */
    agentOverride: z.text({ maxLength: 32 }).optional(),
    /**
     * Per-conversation source, over a bot that reads the code: `"none"`
     * leaves it out, `"write"` gives the session a worktree of its own
     * (#E262), for good since it was picked before the first message.
     */
    sourceOverride: z.enum(["none", "write"]).optional(),
    /**
     * Last turn's context input tokens (fresh + cache).
     */
    contextTokens: z.integer().optional(),
    /**
     * Last turn's reported context window size (absent when CLI omits it).
     */
    contextWindow: z.integer().optional(),
    /**
     * Completed turns in this session.
     */
    turns: z.integer().optional(),
    /**
     * Duration of the last completed turn in milliseconds.
     */
    lastTurnMs: z.integer().optional(),
    /**
     * Resolved source commit SHA reported by Bay while running or on job end.
     */
    commit: z.text({ maxLength: 40 }).optional(),
    /**
     * Resolved source branch/ref name reported by Bay while running.
     */
    ref: z.text({ maxLength: 200 }).optional(),
    /**
     * What the session left unpushed, by host and workspace (#Q6492): the
     * entries that are not `(hostId, workspace)` were left behind by a move.
     */
    keptWork: z.array(chatKeptWorkSchema).max(10).optional(),
  }),
  indexes: [
    { columns: ["roomId", "userId", "agentKey"], unique: true },
    { columns: ["jobId"] },
    { columns: ["sessionId"] },
    { columns: ["pendingCommandId"] },
  ],
});

export type ChatSession = Infer<typeof chatSessions.schema>;
