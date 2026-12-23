import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { users } from "./users.ts";

/**
 * A person one account blocked (#Q6166).
 *
 * - **The account's, not a project's.** It holds in every project the two
 *   share, now and later.
 * - **One way.** It stops what the blocked person sends to the one who
 *   blocked them, and they are never told of it.
 * - It says nothing of rooms, quests and comments, which both keep reading.
 */
export const userBlocks = $entity({
  name: "user_blocks",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    blockerId: db.ref(z.uuid(), () => users.cols.id, { onDelete: "cascade" }),
    blockedId: db.ref(z.uuid(), () => users.cols.id, { onDelete: "cascade" }),
  }),
  indexes: [
    { columns: ["blockerId", "blockedId"], unique: true },
    { columns: ["blockedId"] },
  ],
});

export type UserBlock = Infer<typeof userBlocks.schema>;
