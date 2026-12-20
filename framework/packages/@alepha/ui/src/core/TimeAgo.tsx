import { type DateTime, DateTimeProvider } from "alepha/datetime";
import { ClientOnly, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useState } from "react";

export interface TimeAgoProps {
  /**
   * The instant. The same set `useI18n().l()` takes, `DateTime` included -
   * `DateTimeProvider.now()` returns one, so a narrower type here would make
   * the component unusable from exactly the place that owns the clock.
   */
  value: string | number | Date | DateTime;

  /**
   * The exact form, shown on hover and rendered on the server (there in
   * UTC, so that hydration renders the same text in any timezone).
   *
   * ⚠️ A dayjs format string, not an `Intl` options bag.
   * `I18nLocalizeOptions` has `date` and `number` only - there is no `time` -
   * so `lll` is how a date AND a time are asked for.
   */
  format?: string;

  /**
   * The short form a narrow slot has room for: `now`, `5m`, `23h`, `3d`,
   * `2w`, `1y`, in the reader's language (`Intl`'s narrow units). Weeks run
   * up to a year rather than handing over to months, whose narrow English
   * unit is an `m` that reads as minutes.
   *
   * The server renders no text in this form, only the exact datetime as
   * the title: a full date does not fit the slot it is asked for.
   */
  compact?: boolean;

  /**
   * Re-render once a minute, so the label ages while the page stays open
   * ("now" becomes "1m", then "2m"). Off by default: most call sites sit on
   * a page that is re-read long before the label goes stale.
   */
  live?: boolean;

  className?: string;
}

/**
 * An instant, read as "2 hours ago", with the exact datetime on hover.
 *
 * ## Why a component and not a fifth spelling
 *
 * There were four ways to write this - `dt.of(x).fromNow()`,
 * `dateFormatter.of(x).fromNow()`, `l(x, { date: "fromNow" })` and
 * `<Localize value={x} date="fromNow" />` - and **none of them carried the
 * exact date**. A tooltip added by hand is a tooltip added to some call sites
 * and forgotten on the rest, which is what the Apps table's Last seen column
 * demonstrated by rendering four rows of `Sep 9, 2026 7:00 PM` and making the
 * reader subtract dates to see whether a copy was alive (feedback #P2174).
 *
 * ## ⚠️ The SSR guard is built in, and that is the point
 *
 * A `fromNow()` string is computed from the clock, so it differs between the
 * server render and hydration and trips React #418. Before this component
 * there were 11 `ClientOnly` guards against 42 relative-time call sites: most
 * were simply unguarded. Putting the guard inside means the next call site
 * cannot forget it.
 *
 * The server renders the EXACT datetime rather than nothing. A crawler, a
 * reader with no JavaScript and the first paint all get a true answer instead
 * of a blank, which matters on a page server-rendered for an audience that
 * may never run the client. The visible swap on hydration is the price, and
 * it is a swap from correct to more readable.
 *
 * ⚠️ That exact datetime is written in UTC, and says so. The hydration pass
 * renders the same fallback in the browser, whose timezone is the reader's,
 * not the server's: formatted in the local zone, a prerender made in UTC and
 * hydrated in Paris near midnight disagree on the day, and React throws #418
 * (alepha.dev's docs pages did, on their "Last commit" date). Once mounted,
 * the title carries the reader's local time.
 *
 * ## Where NOT to use it
 *
 * A date somebody CHOSE, rather than one that happened: a release target
 * date, a quest due date. "in 3 months" is not a deadline anyone can plan
 * against, and the relative form actively destroys the information. Relative
 * time is for events - created, updated, last seen, last reported - where the
 * question is "how stale is this" and the answer is the gap, not the date.
 */
const TimeAgo = (props: TimeAgoProps) => {
  const i18n = useI18n();
  const { l } = i18n;
  const dt = useInject(DateTimeProvider);
  const format = props.format ?? "lll";
  // Bumped once a minute while `live`: the render reads the clock again.
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!props.live) return;
    const interval = dt.createInterval(
      () => setTick((n) => n + 1),
      [1, "minute"],
      true,
    );
    return () => dt.clearInterval(interval);
  }, [dt, props.live]);

  // The same text on the server and in the hydration pass, whatever zone
  // either runs in.
  const utc = `${l(props.value, { date: format, timezone: "UTC" })} UTC`;
  const exact = l(props.value, { date: format });

  return (
    <ClientOnly
      fallback={
        <span className={props.className} title={utc}>
          {props.compact ? null : utc}
        </span>
      }
    >
      <span className={props.className} title={exact}>
        {props.compact
          ? compactTimeAgo(
              dt.nowMillis() - dt.of(props.value).valueOf(),
              i18n.lang,
              i18n.tr("timeAgo.now", { default: "now" }),
            )
          : l(props.value, { date: "fromNow" })}
      </span>
    </ClientOnly>
  );
};

export default TimeAgo;

/**
 * The compact label for an age in milliseconds: `now` under a minute (and
 * for an instant in the future, a clock skew rather than an event), then the
 * largest whole unit, in `lang`'s narrow form.
 */
const compactTimeAgo = (ageMs: number, lang: string, now: string): string => {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return now;
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const [value, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : hours < 24
        ? [hours, "hour"]
        : days < 7
          ? [days, "day"]
          : days < 365
            ? [Math.floor(days / 7), "week"]
            : [Math.floor(days / 365), "year"];
  return new Intl.NumberFormat(lang, {
    style: "unit",
    unit,
    unitDisplay: "narrow",
  }).format(value);
};
