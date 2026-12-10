import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * Risky MCP write calls held by Lore's MCP server until the chat session's
 * member approves or denies them on a confirmation card (#E202, #Q4896).
 *
 * Leaf table with no foreign keys (matching `chat_sessions`): deleted by
 * `ChatLifecycle` and moved on project merge by `ChatRoomMerge`.
 *
 * One-shot grants are matched on `(sessionId, userId, tool, argumentsHash)` —
 * never on `jobId` alone — so approving a card after the live job ended still
 * succeeds when the resumed session runs under a new `jobId`.
 */
export const chatPendingCalls = $entity({
  name: "chat_pending_calls",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    projectId: z.integer(),
    roomId: z.uuid(),
    messageId: z.uuid(),
    sessionId: z.uuid(),
    jobId: z.uuid(),
    userId: z.uuid(),
    tool: z.text({ maxLength: 100 }),
    arguments: z.record(z.text(), z.any()),
    argumentsHash: z.text({ maxLength: 64 }),
    status: z.enum(["pending", "approved", "denied", "consumed"]),
    createdAt: db.createdAt(),
    decidedAt: z.datetime().optional(),
    expiresAt: z.datetime(),
  }),
  indexes: [
    { columns: ["sessionId", "userId", "tool", "argumentsHash"] },
    { columns: ["messageId"] },
    { columns: ["projectId"] },
  ],
});

export type ChatPendingCall = Infer<typeof chatPendingCalls.schema>;
