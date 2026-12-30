import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

/**
 * A room of one project (#E161): open to every project member who reads
 * chat, or private to its members.
 *
 * ⚠️ A private room does not exist for anyone outside it: absent from every
 * list and count, and a 404, never a 403, on every action (#Q3925).
 *
 * No room spans projects. A direct message is a private room of two members
 * carrying a canonical `directKey` (`<smallerUserId>:<largerUserId>`) and a
 * generated `dm-*` name (#Q5588).
 */
export const chatRooms = $entity({
  name: "chat_rooms",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * Unique per project, in the `#name` form a mention or a link spells.
     */
    name: z.text({ minLength: 1, maxLength: 80 }),
    private: z.boolean().default(false),
    /**
     * Readable, and refusing new messages, while set.
     */
    archivedAt: z.datetime().optional(),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Marks a member's hidden personal room with an agent (#Q4898, #Q4900,
     * #Q4902): excluded from `ChatRoomService.visibleRooms` and Chat unread
     * counts, visible only to `personalOf`.
     */
    personalOf: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The agent key (`"lore"` or a `bots.id`) paired with a personal
     * room (`personalOf`).
     */
    agent: z.text({ maxLength: 40 }).optional(),
    /**
     * The room's place in the project's list, set by dragging it (a rank
     * with chat:manage). Absent until the list is first reordered: such a
     * room follows the placed ones, by creation date.
     */
    position: z.integer().optional(),
    /**
     * Canonical pair key (`<minUserId>:<maxUserId>`) for a two-person direct
     * message room (#Q5588). Unique per project; absent on regular and personal
     * rooms.
     */
    directKey: z.text({ maxLength: 80 }).optional(),
    /**
     * Custom display title for a personal agent session or `Job` session
     * (#Q5664). Absent until renamed; falls back to the auto-derived first
     * message or job title when unset.
     */
    title: z.text({ maxLength: 120 }).optional(),
    /**
     * The title the bot gave a personal session with its first answer
     * (#Q5987). Its own column, so it never replaces the member's `title`,
     * which wins over it whenever it was set.
     */
    generatedTitle: z.text({ maxLength: 120 }).optional(),
    /**
     * When this agent session was pinned in Agents mode (#Q5590). Only ever
     * set on personal rooms (`personalOf`) or `Job` session rooms
     * (`agent: "runner"`). A session is born pinned, and a job's is unpinned
     * when its job ends (#Q6595).
     */
    pinnedAt: z.datetime().optional(),
    /**
     * Linked `host_jobs.id` for a project-shared `Job` Agent Session room
     * (`personalOf: null`, `agent: "runner"`, #E236, #Q5597). Soft reference
     * (no foreign key), updated to the latest job when the session is resumed.
     */
    hostJobId: z.uuid().optional(),
    /**
     * The project's own room, `#general` (#Q5757): every member who reads
     * chat is in it without a membership row, and nobody leaves, renames,
     * archives or deletes it. Read by every guard and by
     * `ChatRoomService.ensureGeneral`, never the room's name.
     */
    isDefault: db.default(z.boolean(), false),
  }),
  indexes: [
    { columns: ["projectId", "name"], unique: true },
    { columns: ["projectId", "personalOf"] },
    { columns: ["projectId", "directKey"], unique: true },
    { columns: ["projectId", "agent"] },
    // The Bots sidebar (#Q5958): every bot's sessions, newest first.
    { columns: ["projectId", "updatedAt"] },
    { columns: ["hostJobId"] },
  ],
});

export type ChatRoom = Infer<typeof chatRooms.schema>;
