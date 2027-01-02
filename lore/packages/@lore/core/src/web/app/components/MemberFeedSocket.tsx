import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useRoom } from "alepha/react/websocket";
import { useEffect, useRef, useState } from "react";

import { MemberFeedChannels } from "../../../api/schemas/MemberFeedChannels.ts";
import { MemberFeedHub } from "../services/MemberFeedHub.ts";

export interface MemberFeedSocketProps {
  userId: string;
}

/**
 * How long the first connection may take before what the page read meanwhile
 * is read again. Under it, every page load would read its live queries twice;
 * it stays below `reconnectInterval`, so a first attempt that failed always
 * resyncs.
 */
const PROMPT_CONNECTION_MS = 500;

/**
 * The socket itself. It retries forever, backing off to 30 s, so a tab left
 * open through an outage comes back on its own, and resyncs every listener
 * on each reconnection, and on a first connection that was slow to come: the
 * page has read its data by then, and no frame told it what changed since
 * (#Q6933).
 */
const MemberFeedSocket = (props: MemberFeedSocketProps) => {
  const hub = useInject(MemberFeedHub);
  const channel = useInject(MemberFeedChannels).feed;
  const dateTime = useInject(DateTimeProvider);
  const [startedAt] = useState(() => dateTime.nowMillis());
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
        const late = dateTime.nowMillis() - startedAt > PROMPT_CONNECTION_MS;
        if (connections.current > 1 || late) {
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
