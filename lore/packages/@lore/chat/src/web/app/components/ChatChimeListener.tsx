import { useNotificationChime } from "@alepha/ui/shell";
import { useMemberFeed, useNotificationSound } from "@lore/core/web";
import { useStore } from "alepha/react";

import { ChatFeedKind, type ChatServerFrame } from "../../../schemas/index.ts";
import { activeChatRoomAtom } from "../atoms/activeChatRoomAtom.ts";

export interface ChatChimeListenerProps {
  userId: string;
}

/**
 * Plays the notification chime for a chat message meant for the reader
 * (#Q5651): a direct message, or a message naming them. The server marks
 * those frames `chime: true`, only on the reader's copy and never from a
 * room they muted; this adds what only the tab knows. Mounted on every
 * signed-in page, whatever the project: a mention from another project
 * chimes too.
 *
 * Quiet for the reader's own message, when this browser's sound is off, and
 * for the room on screen in a visible tab, which also keeps the reader's
 * other tabs quiet for that message. The chime itself plays once
 * across the reader's tabs (`NotificationChime`).
 */
const ChatChimeListener = (props: ChatChimeListenerProps) => {
  const chime = useNotificationChime();
  const [sound] = useNotificationSound();
  const [active] = useStore(activeChatRoomAtom);

  useMemberFeed<ChatServerFrame>(ChatFeedKind.CHAT, (frame) => {
    if (frame.type !== "message.created" && frame.type !== "message.updated") {
      return;
    }
    if (frame.chime !== true || frame.message.authorId === props.userId) {
      return;
    }
    if (!sound) {
      return;
    }
    if (!document.hidden && active.roomId === frame.roomId) {
      // Read where it lands: taken without a sound, so the reader's hidden
      // tabs do not chime for it either.
      chime.dismiss(frame.message.id);
      return;
    }
    void chime.play({ dedupeKey: frame.message.id });
  });

  return null;
};

export default ChatChimeListener;
