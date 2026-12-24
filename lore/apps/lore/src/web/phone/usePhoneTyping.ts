import { useEffect, useState } from "react";

/**
 * How long a field stays "being typed in" after it lost the focus: a tap on
 * Send blurs it first, and a bar coming back at once would move the button
 * from under the finger.
 */
const SETTLE_MS = 350;

/**
 * Whether a field has the focus, so the phone's keyboard is up.
 *
 * It never ends while a finger is down (#Q6319): the bar's return moves the
 * page up, and the tap would click what moved under the finger, not what was
 * pressed. A tap on a chat message just after Send opened the composer.
 */
export const usePhoneTyping = (): boolean => {
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pressed = false;
    const isTyping = () =>
      !!document.activeElement?.matches(
        'input:not([type="checkbox"], [type="radio"], [type="button"], [type="file"], [type="hidden"]), textarea, [contenteditable]:not([contenteditable="false"])',
      );
    const read = () => {
      clearTimeout(timer);
      if (isTyping()) {
        setTyping(true);
        return;
      }
      // Read again when the finger lifts.
      if (pressed) return;
      // Left for nothing, or for the button being tapped, which takes the
      // focus between the press and the click.
      timer = setTimeout(() => setTyping(isTyping()), SETTLE_MS);
    };
    const onPress = () => {
      pressed = true;
      clearTimeout(timer);
    };
    // Lifted, or taken over by a scroll. The click comes just after.
    const onRelease = () => {
      pressed = false;
      read();
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("pointerup", onRelease, true);
    document.addEventListener("pointercancel", onRelease, true);
    document.addEventListener("focusin", read);
    document.addEventListener("focusout", read);
    // A field that leaves with its page tells nobody: the keyboard going does.
    const view = window.visualViewport;
    view?.addEventListener("resize", read);
    read();
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("pointerup", onRelease, true);
      document.removeEventListener("pointercancel", onRelease, true);
      document.removeEventListener("focusin", read);
      document.removeEventListener("focusout", read);
      view?.removeEventListener("resize", read);
    };
  }, []);

  return typing;
};
