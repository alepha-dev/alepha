import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useEffect, useState } from "react";

/**
 * Milliseconds since `startedAt`, ticking every second while `live` (a
 * running step's card counts up), or `undefined` without a start.
 */
export const useElapsed = (
  startedAt: string | undefined,
  live: boolean,
): number | undefined => {
  const dateTime = useInject(DateTimeProvider);
  const [nowMs, setNowMs] = useState(() => dateTime.nowMillis());

  useEffect(() => {
    if (!live || !startedAt) return;
    const timer = dateTime.createInterval(
      () => {
        setNowMs(dateTime.nowMillis());
      },
      [1, "seconds"],
      true,
    );
    return () => dateTime.clearInterval(timer);
  }, [live, startedAt, dateTime]);

  if (!startedAt) return undefined;
  const startedMs = Date.parse(startedAt);
  return Number.isFinite(startedMs)
    ? Math.max(0, nowMs - startedMs)
    : undefined;
};
