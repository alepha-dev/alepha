import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

/**
 * The order one member gave a project's pinned sessions (#Q6599). Theirs
 * alone: a job's session is pinned for the whole project, and moving it in
 * one list moves it in nobody else's.
 *
 * One row for the whole order, written in one statement. A session is placed
 * as long as it wears the pin it was placed with: unpinned, then pinned
 * again, it is new. What is no longer pinned drops out on the next save.
 */
export const chatSessionOrders = $entity({
  name: "chat_session_orders",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    userId: db.ref(z.uuid(), () => users.cols.id, { onDelete: "cascade" }),
    pins: z.array(z.object({ roomId: z.uuid(), pinnedAt: z.datetime() })),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    { columns: ["projectId", "userId"], unique: true },
    { columns: ["userId"] },
  ],
});

export type ChatSessionOrder = Infer<typeof chatSessionOrders.schema>;
