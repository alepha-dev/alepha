import { useInject } from "alepha/react";
import { useRoom } from "alepha/react/websocket";
import { useEffect, useRef } from "react";

import { MemberFeedChannels } from "../../../api/schemas/MemberFeedChannels.ts";
import { MemberFeedHub } from "../services/MemberFeedHub.ts";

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

export default MemberFeedSocket;
