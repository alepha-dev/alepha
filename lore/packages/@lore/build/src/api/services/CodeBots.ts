/**
 * Whether a commit was written by a bot, read from its author alone: Lore's
 * own identity on a repository it hosts (`lore@noreply.<host>`, and its CI),
 * or a forge's app (`name[bot]`). The patterns are SQL `LIKE`, lower case, so
 * a history filtered in the database and a commit read here agree.
 */
export class CodeBots {
  public static readonly NAMES = ["%[bot]"];
  public static readonly EMAILS = [
    "%[bot]@%",
    "lore@noreply.%",
    "ci@lore.local",
  ];

  public static wrote(name: string, email: string): boolean {
    return (
      CodeBots.NAMES.some((it) => CodeBots.like(it, name)) ||
      CodeBots.EMAILS.some((it) => CodeBots.like(it, email))
    );
  }

  /**
   * `LIKE` with `%` only: no pattern above holds a `_`.
   */
  protected static like(pattern: string, value: string): boolean {
    const source = pattern
      .split("%")
      .map((it) => it.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${source}$`, "is").test(value);
  }
}
