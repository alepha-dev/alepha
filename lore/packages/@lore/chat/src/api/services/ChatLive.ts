import { MemberFeed } from "@lore/core/api";
import { $inject } from "alepha";

import { ChatFeedKind } from "../../schemas/ChatFeedKind.ts";
import type { ChatServerFrame } from "../schemas/chatServerFrameSchema.ts";

/**
 * Sends a chat frame to members' live feeds (#E161), core's since #Q4759:
 * one member is one socket room, so a frame for a chat room is sent to the
 * list of members allowed to see it, as frames of kind `chat`.
 *
 * Best effort: a frame is a hint and the write it describes is already in
 * the database, so a failed send is logged by the feed and never fails the
 * write.
 */
export class ChatLive {
  protected readonly feed = $inject(MemberFeed);

  public async send(userIds: string[], frame: ChatServerFrame): Promise<void> {
    await this.feed.emit(userIds, { kind: ChatFeedKind.CHAT, data: frame });
  }
}
