import { useEffect, useRef, useState } from "react";

/**
 * True for `millis` after `on` turned off while the page watched: what an
 * ending plays, and a card drawn already ended does not.
 */
export const useJustEnded = (on: boolean, millis: number): boolean => {
  const was = useRef(on);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const before = was.current;
    was.current = on;
    if (!before || on) return;
    setEnded(true);
    const timer = setTimeout(() => setEnded(false), millis);
    return () => {
      clearTimeout(timer);
      setEnded(false);
    };
  }, [on, millis]);
  return ended;
};
