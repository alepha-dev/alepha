import { $inject, Alepha } from "alepha";
import { $secure } from "alepha/security";
import { $websocket } from "alepha/websocket";

import { MemberFeedChannels } from "../schemas/MemberFeedChannels.ts";
import { MemberFeedHandlers } from "../services/MemberFeedHandlers.ts";

/**
 * A member's live feed (#Q4759): one socket per signed-in tab, which every
 * package pushes to. It began as chat's socket (#E161, decided by the spike
 * #Q3923, folio #F1528) and moved to core so a page with no chat (a host
 * console, a project without the capability) is reached too.
 *
 * ## One socket per member, the server picks the recipients
 *
 * A signed-in tab opens ONE socket, `/ws/feed?roomId=<its own user id>`:
 * `$secure` says who it is, `canJoin` refuses any other id. The framework's
 * "room" is therefore the member, and on Cloudflare one Durable Object per
 * member, hibernating while idle.
 *
 * Every frame is sent by the server through `MemberFeed.emit`, naming the
 * members allowed to see it at that moment, read from the database by the
 * package that sends it. A member who loses access stops receiving at once:
 * they are no longer named, and nothing has to close a socket.
 *
 * ## A frame is a hint
 *
 * The database is the source of truth. A page refetches what it shows on
 * every reconnection, and a frame it missed is simply not seen.
 *
 * No `$action` here: a `$websocket` acts at boot, so this class is listed in
 * the module's `services` and kept free of request handlers.
 */
export class MemberFeedSocketController {
  public static readonly PATH = MemberFeedChannels.PATH;

  protected readonly channels = $inject(MemberFeedChannels);
  protected readonly alepha = $inject(Alepha);

  socket = $websocket({
    channel: this.channels.feed,
    use: [$secure()],
    canJoin: ({ userId, roomId }) => !!userId && roomId === userId,
    maxConnectionsPerUser: 20,
    // What a tab sends goes to the package that registered its kind.
    // Resolved at call time: a handler reads the database, and this class
    // acts at boot.
    handler: async ({ userId, message }) => {
      if (!userId) return;
      await this.alepha
        .inject(MemberFeedHandlers)
        .handle(userId, message.kind, message.data);
    },
  });
}
