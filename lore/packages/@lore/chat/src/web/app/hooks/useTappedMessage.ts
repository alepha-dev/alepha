import { useEffect, useState } from "react";

/**
 * The message a finger tapped last (#Q5991), whose action bar shows: a
 * touch screen has no hover. A tap anywhere else clears it.
 *
 * Read from the click a tap ends with, so a scroll never counts, and
 * nothing is prevented: a link, an image or a button of the message still
 * does what it does.
 */
export const useTappedMessage = (): [
  tapped: string | undefined,
  clear: () => void,
] => {
  const [tapped, setTapped] = useState<string | undefined>(undefined);
  useEffect(() => {
    let touch = false;
    const onPointerDown = (event: PointerEvent) => {
      touch = event.pointerType === "touch";
    };
    const onClick = (event: MouseEvent) => {
      if (!touch) return;
      const row =
        event.target instanceof Element
          ? event.target.closest("[data-message-id]")
          : undefined;
      setTapped(row?.getAttribute("data-message-id") ?? undefined);
    };
    // Captured: a button of the bar may stop its click.
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
  return [tapped, () => setTapped(undefined)];
};
