import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";

import { MemberFeedSocketController } from "../controllers/MemberFeedSocketController.ts";
import type { MemberFeedFrame } from "../schemas/memberFeedFrameSchema.ts";

/**
 * Sends a frame to members' live feeds (#Q4759). One member is one socket
 * room (see {@link MemberFeedSocketController}), so a frame goes to the list
 * of members the caller read as allowed to see it.
 *
 * Best effort: a frame is a hint and the write it describes is already in
 * the database, so a failed send is logged and never fails the write.
 *
 * ⚠️ Each named member is one Durable Object request on Cloudflare, an
 * offline member's too: send when something changed, never on a timer.
 */
export class MemberFeed {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();

  public async emit(userIds: string[], frame: MemberFeedFrame): Promise<void> {
    const roomIds = [...new Set(userIds)];
    if (roomIds.length === 0) {
      return;
    }
    try {
      await this.alepha
        .inject(MemberFeedSocketController)
        .socket.emit({ roomIds, message: frame });
    } catch (error) {
      this.log.warn(
        "A live feed frame was not sent; pages refetch on reconnect",
        {
          kind: frame.kind,
          recipients: roomIds.length,
          error,
        },
      );
    }
  }
}
