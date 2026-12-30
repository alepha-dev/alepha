import { useEffect, useRef, useState } from "react";

import { prefersReducedMotion } from "./prefersReducedMotion.ts";

/**
 * How long a piece takes to be written: a little more than the time between
 * two of them, so the pen never waits for the next.
 */
const PIECE_MS = 500;

/**
 * What is already there when the page opens is not written again.
 */
const ALREADY_THERE = 600;

/**
 * How many of `total` letters are written now: catches up with what arrived,
 * letter by letter, at the pace it arrives. All of them once `live` is off,
 * or for a reader who asked for less motion.
 */
export const useTypedLength = (total: number, live: boolean): number => {
  const [typed, setTyped] = useState(() => (total > ALREADY_THERE ? total : 0));
  const target = useRef(total);
  target.current = total;

  useEffect(() => {
    if (!live || prefersReducedMotion()) return;
    let at = typed;
    let goal = at;
    let rate = 0;
    let last: number | undefined;
    let frame = 0;
    const write = (now: number) => {
      if (target.current !== goal) {
        goal = target.current;
        rate = (goal - at) / PIECE_MS;
      }
      const elapsed = last === undefined ? 16 : now - last;
      last = now;
      at = rate < 0 ? goal : Math.min(goal, at + rate * elapsed);
      setTyped(Math.floor(at));
      frame = requestAnimationFrame(write);
    };
    frame = requestAnimationFrame(write);
    return () => cancelAnimationFrame(frame);
  }, [live]);

  return live && !prefersReducedMotion() ? Math.min(typed, total) : total;
};
