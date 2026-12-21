/**
 * One issue of a Zod error, as far as this reads it. A union's issue carries
 * every branch's own issues in `errors`.
 */
interface FilterIssue {
  code?: string;
  path?: PropertyKey[];
  message?: string;
  values?: unknown[];
  errors?: FilterIssue[][];
}

/**
 * Why a metric's schema refused its filters, in words a caller can act on
 * (#Q5928): the path and the rule of each problem. "Invalid filters" alone
 * left a bot with nothing to fix.
 */
export class DashboardFilterRefusal {
  /**
   * The most problems one refusal lists.
   */
  protected static readonly MAX = 5;

  public static message(metric: string, error: unknown): string {
    const issues = DashboardFilterRefusal.issuesOf(error);
    const lines = [
      ...new Set(
        issues.flatMap((issue) => DashboardFilterRefusal.describe(issue, "")),
      ),
    ];
    if (lines.length === 0) return `Invalid filters for metric ${metric}`;
    const shown = lines.slice(0, DashboardFilterRefusal.MAX);
    const more = lines.length - shown.length;
    return `Invalid filters for metric ${metric}: ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
  }

  /**
   * The issues of a Zod error, or of an error wrapping one as its cause.
   */
  protected static issuesOf(error: unknown): FilterIssue[] {
    if (!error || typeof error !== "object") return [];
    const { issues, cause } = error as { issues?: unknown; cause?: unknown };
    if (Array.isArray(issues)) return issues as FilterIssue[];
    return DashboardFilterRefusal.issuesOf(cause);
  }

  /**
   * One issue as `path: rule` lines.
   *
   * A union says only "Invalid input": its branches hold the reasons. The
   * branch the value claims by its `type` is the one worth reading; with no
   * branch claimed by a `type`, the types it may take are the rule; and with
   * no `type` at all, the first rule of each branch.
   */
  protected static describe(issue: FilterIssue, under: string): string[] {
    const path = DashboardFilterRefusal.join(under, issue.path ?? []);
    const branches = issue.errors ?? [];
    if (issue.code !== "invalid_union" || branches.length === 0) {
      const rule = (issue.message ?? "not valid").replace(
        /^Invalid input: /,
        "",
      );
      return [`${path || "filters"}: ${rule}`];
    }
    const typeOf = (branch: FilterIssue[]) =>
      branch.find((it) => it.path?.length === 1 && it.path[0] === "type");
    const claimed = branches.filter((branch) => !typeOf(branch));
    if (claimed.length === 1) {
      return claimed[0]!.flatMap((it) =>
        DashboardFilterRefusal.describe(it, path),
      );
    }
    if (claimed.length === 0) {
      const types = branches.flatMap((branch) => typeOf(branch)?.values ?? []);
      return [
        `${DashboardFilterRefusal.join(path, ["type"])}: expected one of ${types.map(String).join(", ")}`,
      ];
    }
    return [
      [
        ...new Set(
          claimed.flatMap((branch) =>
            branch
              .slice(0, 1)
              .flatMap((it) => DashboardFilterRefusal.describe(it, path)),
          ),
        ),
      ].join(" or "),
    ];
  }

  /**
   * `card.blocks[2].label`, from a path and what it continues.
   */
  protected static join(under: string, path: PropertyKey[]): string {
    return path.reduce<string>(
      (at, key) =>
        typeof key === "number"
          ? `${at}[${key}]`
          : at
            ? `${at}.${String(key)}`
            : String(key),
      under,
    );
  }
}
