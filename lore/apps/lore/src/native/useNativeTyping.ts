import { useEffect, useState } from "react";

/**
 * How long a field stays "being typed in" after it lost the focus: a tap on
 * Send blurs it first, and a bar coming back at once would move the button
 * from under the finger.
 */
const SETTLE_MS = 350;

/**
 * Whether a field has the focus, so the phone's keyboard is up.
 */
export const useNativeTyping = (): boolean => {
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      const focused = document.activeElement;
      setTyping(
        !!focused?.matches(
          'input:not([type="checkbox"], [type="radio"], [type="button"], [type="file"], [type="hidden"]), textarea, [contenteditable]:not([contenteditable="false"])',
        ),
      );
    };
    const onFocus = () => {
      clearTimeout(timer);
      read();
    };
    const onBlur = () => {
      clearTimeout(timer);
      timer = setTimeout(read, SETTLE_MS);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    read();
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
    };
  }, []);

  return typing;
};
