import { useEffect, useState } from "react";

import { viewNow } from "./viewNow.ts";

/**
 * The time, going on each second while `runs`: what a duration on screen
 * counts from. It stands still otherwise, and reads the time again when it
 * starts.
 */
export const useViewNow = (runs: boolean): number => {
  const [now, setNow] = useState(viewNow);
  useEffect(() => {
    if (!runs) return;
    const tick = () => setNow(viewNow());
    // The time held since the last run may be old.
    const first = setTimeout(tick);
    const timer = setInterval(tick, 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [runs]);
  return now;
};
