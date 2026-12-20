/**
 * Small pure helpers the job session's cards share (#E245).
 */
export class JobCardFormat {
  /**
   * A step's duration as the cards print it: `840ms`, `3.2s`, `1m 4s`.
   */
  public static duration(ms: number | undefined): string | undefined {
    if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60_000) {
      const seconds = ms / 1000;
      return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
    }
    const total = Math.floor(ms / 1000);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }

  /**
   * A wait in whole minutes, as a paused job counts it: `0m`, `12m`,
   * `2h 5m`.
   */
  public static minutes(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 60_000));
    const hours = Math.floor(total / 60);
    return hours > 0 ? `${hours}h ${total % 60}m` : `${total}m`;
  }

  /**
   * The job page of a host job, where its full log is read.
   */
  public static jobHref(projectSlug: string, jobId: string): string {
    return `/${projectSlug}/jobs/${jobId}`;
  }

  /**
   * A file of the project's repository at a revision, in the code view
   * (`/<project>/code/blob/<revision>/<path>`, each segment encoded so a
   * branch named `q/6` keeps its slash), at a line when given.
   */
  public static codeHref(
    projectSlug: string,
    revision: string,
    path: string,
    line?: number,
  ): string {
    const encode = (value: string) =>
      value
        .split("/")
        .filter((segment) => segment !== "")
        .map(encodeURIComponent)
        .join("/");
    const tail = [encode(revision), encode(path)].filter(Boolean).join("/");
    return `/${projectSlug}/code/blob/${tail}${line ? `#L${line}` : ""}`;
  }

  /**
   * The first line of a command, as its card's header shows it.
   */
  public static firstLine(command: string): string {
    const line =
      command
        .split(/\r?\n/)
        .map((it) => it.trim())
        .find((it) => it.length > 0) ?? command.trim();
    return line;
  }

  /**
   * A file path split into its folder (dimmed) and its name.
   */
  public static splitPath(path: string): { dir: string; name: string } {
    const index = path.lastIndexOf("/");
    return index < 0
      ? { dir: "", name: path }
      : { dir: path.slice(0, index + 1), name: path.slice(index + 1) };
  }
}
