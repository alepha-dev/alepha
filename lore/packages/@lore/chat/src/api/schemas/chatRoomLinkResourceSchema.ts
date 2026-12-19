import { type Infer, z } from "alepha";

/**
 * One Lore resource referenced in a chat room, deduplicated and ordered most
 * recently mentioned first by `listChatRoomLinks` (#Q5602).
 */
export const chatRoomLinkResourceSchema = z.object({
  kind: z.text(),
  letter: z.text(),
  shortId: z.integer(),
  title: z.text(),
  status: z.text().optional(),
  tag: z.text().optional(),
  url: z.text().optional(),
  messageId: z.uuid(),
  mentionedAt: z.datetime(),
});

export type ChatRoomLinkResource = Infer<typeof chatRoomLinkResourceSchema>;
