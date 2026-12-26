import type { LogEntry } from "../schemas/logEntrySchema.ts";

export abstract class LogFormatterProvider {
  public abstract format(entry: LogEntry): string;

  /**
   * What stands in a log line for a value already written above it.
   */
  protected static readonly CIRCULAR = "[Circular]";

  /**
   * The causes of an error, outermost first, up to the first value that is no
   * error. A chain that loops (`a.cause = b`, `b.cause = a`) ends with
   * `"[Circular]"` where it comes back on an error already seen: followed for
   * ever, it threw a `RangeError` out of the `log.error` meant to report it.
   */
  protected causesOf(error: Error): Array<Error | string> {
    const seen = new Set<Error>([error]);
    const causes: Array<Error | string> = [];
    let cause = error.cause;
    while (cause instanceof Error) {
      if (seen.has(cause)) {
        causes.push(LogFormatterProvider.CIRCULAR);
        break;
      }
      seen.add(cause);
      causes.push(cause);
      cause = cause.cause;
    }
    return causes;
  }
}
