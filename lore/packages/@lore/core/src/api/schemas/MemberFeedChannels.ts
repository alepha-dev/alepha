import { z } from "alepha";
import { $channel } from "alepha/websocket";

import { memberFeedFrameSchema } from "./memberFeedFrameSchema.ts";

/**
 * A member's live feed (#Q4759), declared once for both sides: the server's
 * `MemberFeedSocketController` serves it, the signed-in shell holds it.
 *
 * One socket per signed-in tab, whatever page it shows: the `roomId` of the
 * URL is the member's own user id, so the server addresses a frame to the
 * members allowed to see it, and every package pushes through the same one.
 */
export class MemberFeedChannels {
  public static readonly PATH = "/ws/feed";

  feed = $channel({
    path: MemberFeedChannels.PATH,
    description: "A member's live feed, for every package and every project",
    schema: {
      roomId: z.uuid(),
      in: memberFeedFrameSchema,
      out: memberFeedFrameSchema,
    },
  });
}
