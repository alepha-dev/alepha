import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * A wake of an Agents session (#Q5803): Lore starts a turn in the session on
 * its member's behalf, after a timer or on an event, as the bot asked.
 *
 * At most one pending wake per room: `pendingRoomId` holds the room while
 * the wake is pending and is cleared once it fires or is cancelled, under a
 * unique index (NULLs never collide), so a second pending row for the same
 * room cannot be written, whichever replica tries.
 *
 * Leaf table with no foreign keys (matching `chat_pending_calls`): deleted
 * by `ChatLifecycle` with its rooms and moved on a project merge by
 * `ChatRoomMerge`.
 */
export const chatSessionWakes = $entity({
  name: "chat_session_wakes",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    projectId: z.integer(),
    roomId: z.uuid(),
    /**
     * The room while the wake is pending; cleared when it fires or is
     * cancelled.
     */
    pendingRoomId: z.uuid().optional(),
    /**
     * The member whose rights the woken turn uses.
     */
    userId: z.uuid(),
    kind: z.enum(["timer", "event"]),
    /**
     * What the bot wrote for its future self.
     */
    note: z.text({ maxLength: 500 }),
    wakeAt: z.datetime().optional(),
    event: z.text({ maxLength: 100 }).optional(),
    subjectKind: z.text({ maxLength: 40 }).optional(),
    subjectId: z.text({ maxLength: 100 }).optional(),
    /**
     * An event wake on a quest: the status it waits for (#Q5804). Absent,
     * any change of the quest's status fires it.
     */
    targetStatus: z.text({ maxLength: 20 }).optional(),
    /**
     * What happened, kept when an event wake is deferred (#Q5832): its
     * retry comes from the delayed job or the sweep, which carry no event.
     */
    firedEvent: z.text({ maxLength: 500 }).optional(),
    /**
     * Wakes in a row with no member message between them, this one
     * included, and when the first of them was asked.
     */
    chain: z.integer(),
    chainStartedAt: z.datetime(),
    createdAt: db.createdAt(),
    firedAt: z.datetime().optional(),
    cancelledAt: z.datetime().optional(),
    cancelReason: z.text({ maxLength: 500 }).optional(),
  }),
  indexes: [
    { columns: ["pendingRoomId"], unique: true },
    { columns: ["roomId", "createdAt"] },
    { columns: ["projectId"] },
  ],
});

export type ChatSessionWake = Infer<typeof chatSessionWakes.schema>;
