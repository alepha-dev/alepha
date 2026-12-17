import { AlephaError, RuntimeRulesProvider } from "alepha";

/**
 * One browser runtime rule violation, as the page reported it.
 */
export interface BrowserRuntimeViolation {
  /**
   * The runtime rule identifier (e.g. `ui.repeated-action`, `ui.layout-shift`).
   */
  rule: string;
  /**
   * Route pattern or action path when known.
   */
  route?: string;
  /**
   * HTTP method when the violation came from a client request.
   */
  method?: string;
  /**
   * Measured value that crossed the limit.
   */
  measured: number;
  /**
   * Configured rule limit.
   */
  limit: number;
  /**
   * Unit of `measured` and `limit` (`calls`, `ms`, `score`, `count`).
   */
  unit: string;
  /**
   * Whether the violation occurred during cold start.
   */
  coldStart?: boolean;
  /**
   * True when the rule enforces a minimum rather than a maximum.
   */
  below?: boolean;
  /**
   * The page URL where the violation happened.
   */
  url: string;
}

/**
 * Options for {@link RuntimeViolationGuard}.
 */
export interface RuntimeViolationGuardOptions {
  /**
   * Rule names to ignore on this page (for specs intentionally triggering a rule).
   */
  ignore?: string[];
}

/**
 * The part of a Playwright `Page` the guard uses, so this module needs no
 * runtime dependency on `@playwright/test`.
 */
interface GuardedPage {
  url(): string;
  addInitScript<Arg>(script: (arg: Arg) => void, arg: Arg): Promise<void>;
  on(
    event: "console",
    listener: (message: { type(): string; text(): string }) => void,
  ): unknown;
}

/**
 * Fails a Playwright test in teardown if any browser runtime rule fired on its
 * page (`ui.repeated-action`, `ui.slow-interaction`, `ui.layout-shift`,
 * `ui.hydration-mismatch`, etc.).
 *
 * Installs an init script listening for the `alepha:runtime-violation` DOM
 * event dispatched by {@link RuntimeRulesProvider.report} and forwards each
 * violation through the browser console under {@link MARK}.
 *
 * @example
 * ```ts
 * // e2e/fixtures.ts
 * import { test as base } from "@playwright/test";
 * import { RuntimeViolationGuard } from "alepha/testing/playwright";
 *
 * export * from "@playwright/test";
 * export const test = RuntimeViolationGuard.extend(base);
 * ```
 */
export class RuntimeViolationGuard {
  /**
   * The console prefix the in-page listener writes its reports under.
   */
  public static readonly MARK = "[alepha:runtime-violation]";

  /**
   * The DOM `CustomEvent` name listened for on `window`.
   */
  public static readonly EVENT = RuntimeRulesProvider.BROWSER_EVENT;

  /**
   * Wrap a Playwright `test` so its `page` fixture asserts zero browser
   * runtime rule violations in teardown.
   */
  public static extend<T extends { extend: (fixtures: any) => any }>(
    test: T,
    options?: RuntimeViolationGuardOptions,
  ): T {
    return test.extend({
      page: async (
        { page }: { page: GuardedPage },
        // Playwright's fixture callback, usually named `use`: renamed so the
        // React hooks lint does not read it as React's `use`.
        provide: (page: GuardedPage) => Promise<void>,
      ) => {
        const guard = new RuntimeViolationGuard(options);
        await guard.install(page);
        await provide(page);
        guard.assertClean();
      },
    }) as T;
  }

  /**
   * Every violation seen, in order.
   */
  public readonly violations: BrowserRuntimeViolation[] = [];

  protected readonly ignored: Set<string>;

  constructor(options?: RuntimeViolationGuardOptions) {
    this.ignored = new Set(options?.ignore ?? []);
  }

  /**
   * Start listening on `page`. Call before its first navigation.
   */
  public async install(page: GuardedPage): Promise<void> {
    await page.addInitScript(
      ({ event, mark }: { event: string; mark: string }) => {
        window.addEventListener(event, (e) => {
          const detail = (e as CustomEvent).detail;
          if (!detail || typeof detail !== "object") {
            return;
          }
          console.error(
            mark +
              JSON.stringify({
                rule: detail.rule,
                route: detail.route,
                method: detail.method,
                measured: detail.measured,
                limit: detail.limit,
                unit: detail.unit,
                coldStart: Boolean(detail.coldStart),
                ...(detail.below ? { below: true } : {}),
              }),
          );
        });
      },
      {
        event: RuntimeViolationGuard.EVENT,
        mark: RuntimeViolationGuard.MARK,
      },
    );

    page.on("console", (message) => {
      const text = message.text();
      if (!text.startsWith(RuntimeViolationGuard.MARK)) {
        return;
      }
      try {
        const report = JSON.parse(
          text.slice(RuntimeViolationGuard.MARK.length),
        ) as Omit<BrowserRuntimeViolation, "url">;
        if (!report?.rule || this.ignored.has(report.rule)) {
          return;
        }
        this.violations.push({ ...report, url: page.url() });
      } catch {
        // Ignore malformed console lines.
      }
    });
  }

  /**
   * Throw on the first violation, naming its rule, route, and measured value.
   */
  public assertClean(): void {
    const first = this.violations[0];
    if (!first) {
      return;
    }
    const total = this.violations.length;
    const relation = first.below ? "under" : "over";
    const target = first.route
      ? ` on ${first.method ? `${first.method} ` : ""}${first.route}`
      : "";
    throw new AlephaError(
      `Runtime rule violation on ${first.url}: ${first.rule}${target} (${first.measured} ${first.unit} ${relation} ${first.limit})` +
        (total > 1 ? `, and ${total - 1} more` : ""),
    );
  }
}
