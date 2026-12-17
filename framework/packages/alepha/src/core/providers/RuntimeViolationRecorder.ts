import type { Alepha } from "../Alepha.ts";
import { AlephaError } from "../errors/AlephaError.ts";
import type { RuntimeViolation } from "../interfaces/RuntimeRules.ts";
import { $hook, type HookPrimitive } from "../primitives/$hook.ts";

/**
 * Records every runtime rule violation, for a spec to assert on.
 *
 * Inject it before the app starts, run the scenario, then ask:
 *
 * ```ts
 * const violations = alepha.inject(RuntimeViolationRecorder);
 * await alepha.start();
 * await fetch(`${server.hostname}/api/report`);
 * const violation = violations.expectOne("db.repeated-query");
 * expect(violation.measured).toBe(12);
 * ```
 */
export class RuntimeViolationRecorder {
  /**
   * Attach a recorder to `alepha`, whether or not it has started yet.
   *
   * Before `start()` (or if already injected), returns the DI singleton so
   * callers sharing the same `alepha` see the same violations. On an already
   * started instance without the singleton, subscribes directly on
   * `alepha.events` and returns a `stop()` callback to unsubscribe.
   */
  public static listen(alepha: Alepha): {
    recorder: RuntimeViolationRecorder;
    stop: () => void;
  } {
    if (!alepha.isStarted() || alepha.has(RuntimeViolationRecorder)) {
      return {
        recorder: alepha.inject(RuntimeViolationRecorder),
        stop: () => {},
      };
    }
    const recorder = new RuntimeViolationRecorder(false);
    const stop = alepha.events.on("runtime:rule:violated", (violation) => {
      recorder.violations.push(violation);
    });
    return { recorder, stop };
  }

  public readonly violations: RuntimeViolation[] = [];

  protected readonly onViolation?: HookPrimitive<"runtime:rule:violated">;

  constructor(attach = true) {
    if (attach) {
      this.onViolation = $hook({
        on: "runtime:rule:violated",
        handler: (violation) => {
          this.violations.push(violation);
        },
      });
    }
  }

  /**
   * The violations of `rule`, in order.
   */
  public of(rule: string): RuntimeViolation[] {
    return this.violations.filter((violation) => violation.rule === rule);
  }

  /**
   * The one violation of `rule`; throws when there were none, or several.
   */
  public expectOne(rule: string): RuntimeViolation {
    const found = this.of(rule);
    if (found.length !== 1) {
      throw new AlephaError(
        `Expected one '${rule}' violation, got ${found.length}${
          this.violations.length
            ? ` (recorded: ${this.violations.map((it) => `${it.rule} ${it.method ?? ""} ${it.route ?? ""}`.trim()).join(", ")})`
            : ""
        }`,
      );
    }
    return found[0];
  }

  /**
   * Throws when `rule` (or, without one, any rule) was violated.
   */
  public expectNone(rule?: string): void {
    const found = rule ? this.of(rule) : this.violations;
    if (found.length > 0) {
      throw new AlephaError(
        `Expected no${rule ? ` '${rule}'` : ""} violation, got ${found.map((it) => `${it.rule} (${it.measured} ${it.unit} ${it.below ? "under" : "over"} ${it.limit})`).join(", ")}`,
      );
    }
  }

  /**
   * Forget what was recorded.
   */
  public clear(): void {
    this.violations.length = 0;
  }
}
