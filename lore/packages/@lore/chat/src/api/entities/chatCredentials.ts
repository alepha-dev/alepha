import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { chatRooms } from "./chatRooms.ts";

/**
 * The credentials a Lore MCP tool answered to a chat bot (#Q5896): a sigil's
 * token, a persona's sign-in ticket, a machine's enrolment token. Kept so
 * the room's messages and tool trace can hide the value wherever the bot
 * writes it, on any replica and in any later turn.
 *
 * Sealed (`CredentialSealService.CHAT_PURPOSE`), never read back to anyone,
 * and deleted with the room.
 */
export const chatCredentials = $entity({
  name: "chat_credentials",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    roomId: db.ref(z.uuid(), () => chatRooms.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The value, sealed.
     */
    sealed: z.text({ size: "rich" }),
  }),
  indexes: [{ columns: ["roomId"] }],
});

export type ChatCredential = Infer<typeof chatCredentials.schema>;
