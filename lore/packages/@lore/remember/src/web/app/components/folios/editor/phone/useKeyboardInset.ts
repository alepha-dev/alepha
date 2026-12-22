import { useEffect, useState } from "react";

/**
 * How many pixels of the page's bottom the on-screen keyboard covers. A
 * phone's browser shrinks the visual viewport for it and leaves the page's
 * own height alone, so nothing in CSS says it.
 */
export const useKeyboardInset = (enabled: boolean): number => {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || !viewport) return;
    const measure = () =>
      setInset(
        Math.max(
          0,
          Math.round(window.innerHeight - viewport.height - viewport.offsetTop),
        ),
      );
    measure();
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
      setInset(0);
    };
  }, [enabled]);

  return inset;
};
