import type { LogEntry } from "../schemas/logEntrySchema.ts";
import { LogFormatterProvider } from "./LogFormatterProvider.ts";

export class RawFormatterProvider extends LogFormatterProvider {
  public format(entry: LogEntry): string {
    let output = "";

    output += `${entry.message}`;

    if (entry.data instanceof Error) {
      output += `\n${entry.data.message}`;
      for (const cause of this.causesOf(entry.data)) {
        output += `\nCaused by: ${typeof cause === "string" ? cause : cause.message}`;
      }
    }

    return output;
  }
}
