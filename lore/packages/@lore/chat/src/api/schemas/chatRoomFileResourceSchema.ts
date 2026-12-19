import { type Infer, z } from "alepha";

/**
 * One attachment shared in a chat room, returned newest first by
 * `listChatRoomFiles` (#Q5602). Its `url` points at `/api/files/:id`, which is
 * enforced by `ChatFileAccess`.
 */
export const chatRoomFileResourceSchema = z.object({
  id: z.uuid(),
  name: z.text(),
  mimeType: z.text(),
  size: z.number(),
  url: z.text(),
  messageId: z.uuid(),
  authorId: z.uuid().optional(),
  agent: z.text().optional(),
  agentName: z.text().optional(),
  createdAt: z.datetime(),
});

export type ChatRoomFileResource = Infer<typeof chatRoomFileResourceSchema>;
