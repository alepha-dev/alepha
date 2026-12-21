import { DateTimeProvider, type Timeout } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useCallback, useEffect, useRef } from "react";

/**
 * How long a burst of changes is gathered before the page reads: an import
 * or an agent writing ten folios costs one read, not ten.
 */
const GATHER_MS = 200;

/**
 * A read asked for by a live frame. Calls are gathered into one, and a
 * hidden tab waits to be visible, so a frame never makes a tab nobody looks
 * at read.
 */
export const useCoalescedRead = (read: () => void): (() => void) => {
  const dateTime = useInject(DateTimeProvider);
  const latest = useRef(read);
  latest.current = read;
  const pending = useRef(false);
  const timer = useRef<Timeout | undefined>(undefined);

  const flush = useCallback(() => {
    if (!pending.current || document.hidden) return;
    pending.current = false;
    latest.current();
  }, []);

  useEffect(() => {
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      if (timer.current) dateTime.clearTimeout(timer.current);
    };
  }, [dateTime, flush]);

  return useCallback(() => {
    pending.current = true;
    if (timer.current) dateTime.clearTimeout(timer.current);
    timer.current = dateTime.createTimeout(flush, GATHER_MS);
  }, [dateTime, flush]);
};
