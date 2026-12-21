import { $atom, z } from "alepha";

/**
 * The chat room open on the Chat page, by id (#Q5651): a frame names its
 * room by id while the page's URL names it by name, so the page says which
 * one it shows and the chime stays quiet for a message the reader is
 * already looking at. Empty when no room is open.
 */
export const activeChatRoomAtom = $atom({
  name: "lore.chat.activeRoom",
  schema: z.object({
    projectId: z.integer().optional(),
    roomId: z.text().optional(),
  }),
  default: {},
});
