export type WebVitalMetric = "lcp" | "cls" | "inp" | "fcp" | "ttfb";

/**
 * A finalised metric. `value` is raw: milliseconds, and the unitless score for
 * `cls`.
 */
export interface WebVital {
  metric: WebVitalMetric;
  value: number;
  path: string;
}

/**
 * Live INP or CLS reading emitted as soon as an interaction or layout shift is
 * observed, without waiting for `visibilitychange` -> `hidden`.
 */
export interface WebVitalLiveSample {
  metric: "inp" | "cls";
  value: number;
  path: string;
  /**
   * Non-PII target identifier: strictly tag name plus optional `data-testid`
   * or ARIA `role` (never text content, input values, `aria-label`, or `id`).
   */
  target?: string;
  /**
   * Event type for INP entries (e.g. `"click"`, `"keydown"`, `"pointerdown"`).
   */
  eventType?: string;
}

type LiveSink = (sample: WebVitalLiveSample) => void;

/**
 * The `layout-shift` entry, which TypeScript's `lib.dom` still does not
 * declare. Kept local rather than declared globally: an ambient global in a
 * published package leaks into every consumer that compiles this source, and
 * the two fields below are all this file ever reads.
 */
interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
}

/**
 * `PerformanceObserverInit` plus `durationThreshold`, which the Event Timing
 * API accepts and `lib.dom` has not caught up with. Same reasoning as
 * {@link LayoutShiftEntry}: local, not global.
 */
type ObserverInit = PerformanceObserverInit & { durationThreshold?: number };
type Sink = (vital: WebVital) => void;

/**
 * The path a metric belongs to, asked for at the moment the metric is
 * measured rather than at the moment it is reported.
 *
 * That distinction is the whole point. LCP, CLS and INP are finalised when the
 * page is hidden, and in a client-routed app the visitor has usually moved on
 * by then - so reading the path at report time filed the numbers of the page
 * they measured under whatever page happened to be on screen when the tab lost
 * focus.
 */
type PathResolver = () => string;

/**
 * Collects Core Web Vitals via PerformanceObserver and reports finalized
 * values, raw: what a sink buckets them into is the sink's business.
 * Browser-guarded.
 */
export class WebVitalsCollector {
  /**
   * A shift this long after the previous one opens a new session window, in
   * milliseconds.
   */
  public static readonly SHIFT_GAP_MS = 1000;

  /**
   * The longest a session window lasts, in milliseconds.
   */
  public static readonly SHIFT_WINDOW_MS = 5000;

  /**
   * Metric/path pairs already emitted, keyed `metric:path`.
   *
   * Keyed by both because CLS and INP are now measured PER PATH: a visitor who
   * reads three pages has three page layouts to have shifted and three sets of
   * interactions to have been slow, and one sample each is the honest reading.
   * `lcp`, `fcp` and `ttfb` still happen once, at load, so their key never
   * repeats either way.
   */
  protected readonly reported = new Set<string>();

  /**
   * The largest contentful paint seen so far, reported at hidden like the
   * other accumulating metrics, and the path it painted on.
   */
  protected lcp = 0;
  protected lcpPath?: string;

  /**
   * The layout shift score of each path: its largest session window so far.
   */
  protected readonly cls = new Map<string, number>();

  /**
   * The session window still open: the shifts it holds, summed, and when its
   * first and last ones happened.
   */
  protected shiftWindow?: {
    path: string;
    first: number;
    last: number;
    value: number;
  };

  /**
   * Whether {@link onLcp} has already run. LCP is dispatched once per larger
   * element, but the signal callers want is "the main content has painted",
   * which only the first one carries.
   */
  protected lcpNotified = false;

  protected readonly sink: Sink;
  protected readonly onLcp?: () => void;
  protected readonly currentPath: PathResolver;
  protected readonly onLive?: LiveSink;
  protected readonly observers: PerformanceObserver[] = [];
  protected finalizeListener?: () => void;

  /**
   * @param sink receives each finalized metric.
   * @param onLcp runs once, when the first LCP entry arrives. This is a
   *   *timing* signal, not a measurement: the value still goes to `sink` at
   *   hidden, where it is final. A caller uses it to decide when the page has
   *   settled enough to talk to a server.
   * @param currentPath answers "which page is on screen right now". Supplied
   *   by the caller rather than read from `location` here, because the caller
   *   is the one that knows about client-side navigation - and because
   *   reading `location` inside a `buffered: true` observer callback can land
   *   after a navigation the entry predates.
   * @param onLive optional callback invoked immediately when a `layout-shift`
   *   or `event` (INP) entry is observed, preserving {@link sink}'s finalized
   *   reporting on `visibilitychange`.
   */
  constructor(
    sink: Sink,
    onLcp?: () => void,
    currentPath: PathResolver = () =>
      typeof location === "undefined" ? "/" : location.pathname,
    onLive?: LiveSink,
  ) {
    this.sink = sink;
    this.onLcp = onLcp;
    this.currentPath = currentPath;
    this.onLive = onLive;
  }

  /**
   * Records an LCP candidate and, the first time, fires {@link onLcp}.
   */
  protected noteLcp(value: number) {
    this.lcp = value;
    // The path as of the paint, not as of the report. LCP entries stop
    // arriving at the first interaction, so in practice this is the document's
    // own path - which is exactly the one it should be filed under.
    this.lcpPath ??= this.currentPath();
    if (this.lcpNotified) return;
    this.lcpNotified = true;
    this.onLcp?.();
  }

  /**
   * The visitor opened another page: a burst of layout shifts under way ends
   * here. The caller says so because the path alone may not: two pages can
   * share one (a route pattern), and a visitor can come back to the page they
   * just left.
   */
  public navigated(): void {
    this.shiftWindow = undefined;
  }

  /**
   * Adds a layout shift to its session window and answers the path's score,
   * as Web Vitals defines Cumulative Layout Shift: the largest window, not
   * the sum of every shift since the page was opened, which only grows with
   * the length of the visit.
   */
  protected noteShift(path: string, at: number, value: number): number {
    const open = this.shiftWindow;
    const window =
      open &&
      open.path === path &&
      at - open.last < WebVitalsCollector.SHIFT_GAP_MS &&
      at - open.first < WebVitalsCollector.SHIFT_WINDOW_MS
        ? { ...open, last: at, value: open.value + value }
        : { path, first: at, last: at, value };
    this.shiftWindow = window;
    const score = Math.max(this.cls.get(path) ?? 0, window.value);
    this.cls.set(path, score);
    return score;
  }

  /**
   * Emits a metric, at most once per metric AND path.
   *
   * The guard is not defensive tidying: two of the three callers fired twice
   * in production. `ttfb` arrived on every page view as two identical samples
   * milliseconds apart: `safeObserve` registers with `buffered: true`, and the
   * navigation entry is delivered both from the buffer and again when the
   * timeline dispatches it. `fcp` can do the same. And `finalize` runs on every
   * `visibilitychange` to hidden, so a visitor who tabs away twice reported
   * `lcp`/`cls`/`inp` twice.
   *
   * Dropping the later report rather than replacing the earlier one is the
   * right way round for a sink that buckets samples into a histogram: a second
   * sample is a second page, so a duplicate does not shift the percentile, it
   * inflates the population that the percentile is computed over, and one
   * visitor starts counting as two. Reporting `cls` only at the first hidden
   * does forfeit shift that accrues after a return to the tab; that is the
   * cheaper error, and the one a histogram can actually survive.
   *
   * The key includes the path because a second PAGE genuinely is a second
   * sample: three pages read means three layouts that could have shifted. What
   * the guard still catches is the same page reported twice, which is the
   * duplicate that inflates the population.
   */
  public report(
    metric: WebVitalMetric,
    value: number,
    path = this.currentPath(),
  ) {
    const key = `${metric}:${path}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.sink({ metric, value, path });
  }

  /**
   * Wire PerformanceObserver entry types. Guarded: no-op outside the browser
   * or when PerformanceObserver is missing. CLS + INP accumulate and are
   * finalized when the page is hidden.
   */
  public observe() {
    if (
      typeof window === "undefined" ||
      typeof PerformanceObserver === "undefined"
    )
      return;

    // FCP: paint entry "first-contentful-paint"
    this.safeObserve<PerformancePaintTiming>("paint", (entries) => {
      for (const e of entries) {
        if (e.name === "first-contentful-paint")
          this.report("fcp", e.startTime);
      }
    });

    // LCP: last largest-contentful-paint entry wins; report on hidden.
    this.safeObserve<LargestContentfulPaint>(
      "largest-contentful-paint",
      (entries) => {
        const last = entries[entries.length - 1];
        if (last)
          this.noteLcp(last.renderTime || last.loadTime || last.startTime);
      },
    );

    // CLS: the largest session window of layout shifts without recent input,
    // per path. One score across a visit would attribute one page's jumpiness
    // to every other page the visitor went on to read.
    // Whether this browser measures layout shift at all. Observing a type it
    // does not have is ignored without a word, so asking is the only way to
    // tell "nothing shifted" from "nothing can be seen".
    const clsMeasured = this.supports("layout-shift");
    this.safeObserve<LayoutShiftEntry>("layout-shift", (entries) => {
      for (const e of entries) {
        if (e.hadRecentInput) continue;
        const path = this.currentPath();
        const value = this.noteShift(path, e.startTime || 0, e.value || 0);
        this.onLive?.({ metric: "cls", value, path });
      }
    });

    // INP: max event "interactionId" duration (approx - max event duration),
    // per path. An interaction belongs to the page it was made on.
    const inp = new Map<string, number>();
    this.safeObserve<PerformanceEventTiming & { target?: EventTarget | null }>(
      "event",
      (entries) => {
        for (const e of entries) {
          const dur = e.duration || 0;
          if (!e.interactionId) continue;
          const path = this.currentPath();
          if (dur > (inp.get(path) ?? 0)) inp.set(path, dur);
          this.onLive?.({
            metric: "inp",
            value: dur,
            path,
            target: this.safeInteractionTarget(e.target),
            ...(e.name ? { eventType: e.name } : {}),
          });
        }
      },
    );

    // TTFB: navigation entry responseStart. Delivered twice (once from the
    // buffer, once on dispatch), so `report` deduplicates it.
    this.safeObserve<PerformanceNavigationTiming>("navigation", (entries) => {
      const nav = entries[0];
      if (nav?.responseStart) this.report("ttfb", nav.responseStart);
    });

    // Finalize accumulating metrics on hidden, each under the path it was
    // measured on rather than the one on screen at this moment.
    const finalize = () => {
      if (document.visibilityState !== "hidden") return;
      if (this.lcp) this.report("lcp", this.lcp, this.lcpPath);
      // Zero shift is a result, so a path with no entries at all still reports
      // one - but only the current one: a page nothing shifted on and nobody
      // is looking at any more has nothing to say. And only where shift is
      // measured: elsewhere a zero would be a score nobody took.
      if (clsMeasured && !this.cls.has(this.currentPath()))
        this.cls.set(this.currentPath(), 0);
      for (const [path, value] of this.cls) this.report("cls", value, path);
      for (const [path, value] of inp) {
        if (value) this.report("inp", value, path);
      }
    };
    this.finalizeListener = finalize;
    document.addEventListener("visibilitychange", finalize);
  }

  /**
   * Disconnect all registered `PerformanceObserver`s and remove the
   * `visibilitychange` listener.
   */
  public disconnect(): void {
    for (const observer of this.observers) {
      try {
        observer.disconnect();
      } catch {
        // Ignore disconnect errors in synthetic environments.
      }
    }
    this.observers.length = 0;
    if (this.finalizeListener && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.finalizeListener);
      this.finalizeListener = undefined;
    }
  }

  protected static readonly INTERACTIVE_TAGS = new Set([
    "button",
    "a",
    "input",
    "textarea",
    "select",
  ]);

  protected static readonly SAFE_ANCESTOR_SELECTOR =
    "[data-testid], [role], button, a, input, textarea, select";

  protected static readonly MAX_ANCESTOR_HOPS = 8;

  protected formatSafeElement(el: {
    tagName?: unknown;
    getAttribute?: (name: string) => string | null;
  }): { label: string; significant: boolean } | undefined {
    if (typeof el.tagName !== "string" || !el.tagName) {
      return undefined;
    }
    const tag = el.tagName.toLowerCase();
    const testId = el.getAttribute?.("data-testid")?.trim();
    if (testId) {
      return {
        label: `${tag}[data-testid="${testId.slice(0, 64)}"]`,
        significant: true,
      };
    }
    const role = el.getAttribute?.("role")?.trim();
    if (role) {
      return {
        label: `${tag}[role="${role.slice(0, 32)}"]`,
        significant: true,
      };
    }
    return {
      label: tag,
      significant: WebVitalsCollector.INTERACTIVE_TAGS.has(tag),
    };
  }

  /**
   * Extract a strictly non-PII identifier for an interaction target: lowercase
   * tag name plus optional `data-testid` or ARIA `role` only. When `target` is
   * an unlabelled non-interactive child node (such as an `<svg>`, `<path>` or
   * `<span>` inside a button), walks up via `closest` to the nearest enclosing
   * labelled or interactive element before falling back to its bare tag name.
   * Never reads `textContent`, `value`, `aria-label`, or dynamic `id`.
   */
  protected safeInteractionTarget(
    target: EventTarget | null | undefined,
  ): string | undefined {
    if (!target || typeof target !== "object") {
      return undefined;
    }
    type SafeElementLike = {
      tagName?: unknown;
      getAttribute?: (name: string) => string | null;
      closest?: (selector: string) => unknown;
      parentElement?: SafeElementLike | null;
      parentNode?: unknown;
    };
    const raw = target as SafeElementLike;
    const el =
      typeof raw.tagName === "string" && raw.tagName
        ? raw
        : (raw.parentElement ?? undefined);
    if (!el) {
      return undefined;
    }
    const direct = this.formatSafeElement(el);
    if (!direct) {
      return undefined;
    }
    if (direct.significant) {
      return direct.label;
    }

    const parentNode = el.parentNode as SafeElementLike | null | undefined;
    const parent =
      el.parentElement ??
      (parentNode && typeof parentNode.closest === "function"
        ? parentNode
        : null);
    let cursor: SafeElementLike | null | undefined = parent ?? el;

    for (
      let hops = 0;
      hops < WebVitalsCollector.MAX_ANCESTOR_HOPS && cursor;
      hops++
    ) {
      if (typeof cursor.closest !== "function") {
        break;
      }
      let matched: SafeElementLike | null = null;
      try {
        matched = cursor.closest(
          WebVitalsCollector.SAFE_ANCESTOR_SELECTOR,
        ) as SafeElementLike | null;
      } catch {
        break;
      }
      if (!matched || matched === el) {
        break;
      }
      const formatted = this.formatSafeElement(matched);
      if (formatted?.significant) {
        return formatted.label;
      }
      const matchedParentNode = matched.parentNode as
        | SafeElementLike
        | null
        | undefined;
      const next =
        matched.parentElement ??
        (matchedParentNode && typeof matchedParentNode.closest === "function"
          ? matchedParentNode
          : null);
      if (!next || next === cursor) {
        break;
      }
      cursor = next;
    }

    return direct.label;
  }

  /**
   * Whether the browser dispatches entries of `type`. A browser too old to
   * say (no `supportedEntryTypes`) is taken as not supporting it.
   */
  protected supports(type: string): boolean {
    return PerformanceObserver.supportedEntryTypes?.includes(type) ?? false;
  }

  protected safeObserve<T extends PerformanceEntry>(
    type: string,
    cb: (entries: T[]) => void,
  ) {
    try {
      const po = new PerformanceObserver((list) =>
        cb(list.getEntries() as T[]),
      );
      this.observers.push(po);
      // buffered:true catches entries dispatched before observe() ran.
      // The Event Timing API only delivers interactions slower than
      // `durationThreshold`, 104 ms by default: every fast interaction
      // used to be invisible, so a responsive page reported no INP at all
      // and the p75 was taken over slow interactions only. 16 is the
      // minimum the API accepts.
      po.observe({
        type,
        buffered: true,
        ...(type === "event" ? { durationThreshold: 16 } : {}),
      } satisfies ObserverInit);
    } catch {
      /* entry type unsupported in this browser: skip */
    }
  }
}
