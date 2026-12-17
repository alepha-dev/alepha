import { AlephaError } from "../errors/AlephaError.ts";
import type { RuntimeViolation } from "../interfaces/RuntimeRules.ts";
import { $hook } from "../primitives/$hook.ts";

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
  public readonly violations: RuntimeViolation[] = [];

  protected readonly onViolation = $hook({
    on: "runtime:rule:violated",
    handler: (violation) => {
      this.violations.push(violation);
    },
  });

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
