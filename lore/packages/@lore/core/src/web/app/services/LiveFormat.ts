/**
 * How the live parts of a job print a time.
 */
export class LiveFormat {
  /**
   * Whole seconds, so a counter ticks once a second: `7s`, `1m 52s`,
   * `1h 4m`.
   */
  public static elapsed(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
      return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
    }
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }

  /**
   * Whole minutes past the first one, for a label read at a glance: `17m`.
   */
  public static minutes(ms: number): string {
    return LiveFormat.elapsed(ms < 60_000 ? ms : ms - (ms % 60_000));
  }
}
