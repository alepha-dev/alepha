import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useEffect, useState } from "react";

/**
 * Milliseconds since `startedAt`, ticking every `every` seconds while
 * `live` (a running step's card counts up), or `undefined` without a
 * start.
 */
export const useElapsed = (
  startedAt: string | undefined,
  live: boolean,
  /**
   * Seconds between ticks: a label in minutes needs no second-by-second
   * render.
   */
  every = 1,
): number | undefined => {
  const dateTime = useInject(DateTimeProvider);
  const [nowMs, setNowMs] = useState(() => dateTime.nowMillis());

  useEffect(() => {
    if (!live || !startedAt) return;
    const timer = dateTime.createInterval(
      () => {
        setNowMs(dateTime.nowMillis());
      },
      [every, "seconds"],
      true,
    );
    return () => dateTime.clearInterval(timer);
  }, [live, startedAt, dateTime, every]);

  if (!startedAt) return undefined;
  const startedMs = Date.parse(startedAt);
  return Number.isFinite(startedMs)
    ? Math.max(0, nowMs - startedMs)
    : undefined;
};
