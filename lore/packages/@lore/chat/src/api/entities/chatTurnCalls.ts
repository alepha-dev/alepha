import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { chatMessages } from "./chatMessages.ts";
import { chatRooms } from "./chatRooms.ts";

/**
 * A Lore MCP tool a chat turn called (#E249): one row per tool and
 * arguments hash, keyed by the answer the turn writes, so "this turn" is
 * that answer's rows and a new turn starts with none. A card's `{ tool }`
 * source must name one. Insert-only, unique on `(answerId, tool,
 * argumentsHash)`: calls a model makes in parallel are all kept.
 */
export const chatTurnCalls = $entity({
  name: "chat_turn_calls",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    answerId: db.ref(z.uuid(), () => chatMessages.cols.id, {
      onDelete: "cascade",
    }),
    roomId: db.ref(z.uuid(), () => chatRooms.cols.id, {
      onDelete: "cascade",
    }),
    tool: z.text({ maxLength: 64 }),
    argumentsHash: z.text({ maxLength: 64 }),
  }),
  indexes: [{ columns: ["answerId", "tool", "argumentsHash"], unique: true }],
});

export type ChatTurnCall = Infer<typeof chatTurnCalls.schema>;
