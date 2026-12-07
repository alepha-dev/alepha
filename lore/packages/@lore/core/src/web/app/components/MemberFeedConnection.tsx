import { useInject } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useRoom } from "alepha/react/websocket";
import { useEffect, useRef } from "react";

import { MemberFeedChannels } from "../../../api/schemas/MemberFeedChannels.ts";
import { MemberFeedHub } from "../services/MemberFeedHub.ts";

/**
 * The member's live feed (#Q4759), held once at the layout's root for a
 * signed-in member, whatever the page, the project and its capabilities: one
 * socket per tab that every package listens to through `useMemberFeed`.
 * Signed out, it opens none, and the server's render none either.
 */
const MemberFeedConnection = () => {
  const auth = useAuth();
  const userId = auth.user?.id;
  // In the browser only: a socket is no part of the server's render, whose
  // container holds no websocket client. Both sides draw nothing, so the
  // hydration matches.
  const browser = typeof window !== "undefined";
  return browser && userId ? <MemberFeedSocket userId={userId} /> : null;
};

export interface MemberFeedSocketProps {
  userId: string;
}

/**
 * The socket itself. It retries forever, backing off to 30 s, so a tab left
 * open through an outage comes back on its own, and resyncs every listener
 * on each reconnection after the first.
 */
const MemberFeedSocket = (props: MemberFeedSocketProps) => {
  const hub = useInject(MemberFeedHub);
  const channel = useInject(MemberFeedChannels).feed;
  const connections = useRef(0);

  const room = useRoom(
    {
      roomId: props.userId,
      channel,
      handler: (frame) => hub.publish(frame),
      autoReconnect: true,
      reconnectInterval: 1000,
      maxReconnectInterval: 30_000,
      maxReconnectAttempts: -1,
      onConnect: () => {
        connections.current += 1;
        if (connections.current > 1) {
          hub.resync();
        }
      },
    },
    [props.userId, channel],
  );

  const send = room.send;
  useEffect(() => {
    hub.connect(send);
    return () => hub.connect(undefined);
  }, [hub, send]);

  return null;
};

export default MemberFeedConnection;
