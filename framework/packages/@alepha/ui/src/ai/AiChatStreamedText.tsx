import { type ReactNode, useLayoutEffect, useSyncExternalStore } from "react";

import { MarkdownFadeContext } from "../markdown/MarkdownFadeContext.ts";
import type { StreamReveal } from "./StreamReveal.ts";

export interface AiChatStreamedTextProps {
  reveal: StreamReveal;
  children: (text: string) => ReactNode;
  /**
   * Called once each new part of the text is laid out, before it is painted:
   * the thread follows its newest line.
   */
  onShown?: () => void;
}

/**
 * The one part of the thread that renders as a streamed text is revealed.
 * Every `MarkdownView` in it fades its new words in.
 */
export const AiChatStreamedText = (props: AiChatStreamedTextProps) => {
  const { reveal } = props;
  const text = useSyncExternalStore(
    reveal.subscribe,
    reveal.shown,
    reveal.shown,
  );
  useSyncExternalStore(reveal.subscribe, reveal.settled, reveal.settled);
  useLayoutEffect(() => props.onShown?.(), [text]);
  return (
    <MarkdownFadeContext.Provider value={reveal.fade}>
      {props.children(text)}
    </MarkdownFadeContext.Provider>
  );
};
