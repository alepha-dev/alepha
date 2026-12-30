import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { StreamReveal } from "./StreamReveal.ts";

export interface UseStreamRevealOptions {
  text: string;
  /**
   * More of it is expected.
   */
  streaming: boolean;
  /**
   * Changes when a lost connection is back: the text read again next shows
   * at once.
   */
  revision?: number;
}

/**
 * The reveal of a streamed answer, drawn with `AiChatStreamedText`: it flows
 * word by word at the pace it is written, instead of jumping by the blocks
 * the stream delivers, and each word fades in.
 *
 * Only text that arrives after the first render animates: text that was
 * there on it (the history, a page opened in the middle of an answer), an
 * edit, and everything under `prefers-reduced-motion` show at once.
 */
export const useStreamReveal = (
  options: UseStreamRevealOptions,
): StreamReveal => {
  const { text, streaming, revision } = options;
  const [reveal] = useState(() => new StreamReveal(text));
  const read = useRef({ revision, text, streaming });
  useLayoutEffect(() => {
    const last = read.current;
    const readAgain = last.revision !== revision && last.text !== text;
    // Words added to a finished message that had none (a file's caption).
    const edited = !last.streaming && !streaming && last.text === "";
    if (readAgain || edited) reveal.show(text);
    read.current = {
      revision: readAgain ? revision : last.revision,
      text,
      streaming,
    };
    reveal.update(text, streaming);
  }, [text, streaming, revision]);
  useEffect(() => {
    reveal.resume();
    return () => reveal.stop();
  }, [reveal]);
  return reveal;
};
