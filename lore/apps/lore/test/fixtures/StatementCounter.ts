import { OrmRuntimeRules, type StatementSite } from "alepha/orm";

/**
 * Counts the statements each unit of work (a request, a job run) sends, the
 * way `db.too-many-queries` does: raw reads and writes included, a read
 * answered by the ORM's cache left out. `ReadCounter` counts repository reads
 * only.
 *
 * Substitute it for the rules before the ORM registers, `reset()` right
 * before the measured call, then read `count` and, when it goes up, `shapes`:
 *
 * ```ts
 * alepha.with({ provide: OrmRuntimeRules, use: StatementCounter });
 * ```
 */
export class StatementCounter extends OrmRuntimeRules {
  protected counted: Array<{ route?: string; shape: string }> = [];

  public reset(): void {
    this.counted = [];
  }

  /**
   * How many statements the units of `route` sent since {@link reset}.
   */
  public count(route: string): number {
    return this.counted.filter((it) => it.route === route).length;
  }

  /**
   * The same statements by shape (`<op> <table>`), the most repeated first.
   */
  public shapes(route: string): Record<string, number> {
    const counts = new Map<string, number>();
    for (const it of this.counted) {
      if (it.route === route) {
        counts.set(it.shape, (counts.get(it.shape) ?? 0) + 1);
      }
    }
    return Object.fromEntries([...counts].toSorted((a, b) => b[1] - a[1]));
  }

  public override end(statement: StatementSite, durationMs: number): void {
    if (!statement.cached) {
      this.counted.push({
        route: statement.unit?.route,
        shape: `${statement.op} ${statement.table}`.trim(),
      });
    }
    super.end(statement, durationMs);
  }
}
