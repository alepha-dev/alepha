import type { StreamRedactor } from "./redact.ts";

/**
 * What a job's log keeps of Claude Code's partial messages (#Q6590): the
 * input of the Lore calls that write a quest, a folio or an epic, so the
 * job's session shows it being written. Every other partial message repeats
 * what a whole one says a moment later, and is dropped: kept, they would be
 * most of the log.
 *
 * The pieces, a few letters each, are merged into one line every
 * {@link WriteCallStream.MERGE_MILLIS}. The end of an input is left out: the
 * call itself follows, whole.
 *
 * A secret is written in several pieces, which the log's own redaction, line
 * by line, cannot see: the input goes through a redactor of its own first.
 */
export class WriteCallStream {
  public static readonly MERGE_MILLIS = 400;
  /** What one call may write to the log this way. */
  public static readonly MAX_CHARS = 256 * 1024;
  public static readonly CALL =
    /^mcp__lore__(quest|folio|epic)_(create|update)$/;

  protected call?: {
    index: unknown;
    text: string;
    since: number;
    written: number;
    redactor: StreamRedactor;
  };

  protected readonly write: (line: string) => void;
  protected readonly redactor: () => StreamRedactor;
  protected readonly now: () => number;

  constructor(
    write: (line: string) => void,
    redactor: () => StreamRedactor,
    now: () => number = () => performance.now(),
  ) {
    this.write = write;
    this.redactor = redactor;
    this.now = now;
  }

  /** Takes a partial message; answers false for any other line. */
  public line(line: string): boolean {
    if (!line.includes('"stream_event"')) return false;
    let message: Record<string, any>;
    try {
      message = JSON.parse(line);
    } catch {
      return false;
    }
    if (message?.type !== "stream_event") return false;
    // A subagent's calls count their blocks beside the agent's own.
    if (message.parent_tool_use_id) return true;
    const event = message.event;
    if (event?.type === "content_block_start") {
      this.call = undefined;
      const block = event.content_block;
      if (
        block?.type === "tool_use" &&
        typeof block.name === "string" &&
        WriteCallStream.CALL.test(block.name)
      ) {
        this.write(`${line}\n`);
        this.call = {
          index: event.index,
          text: "",
          since: this.now(),
          written: 0,
          redactor: this.redactor(),
        };
      }
    } else if (event?.type === "content_block_delta") {
      this.piece(event);
    } else {
      this.call = undefined;
    }
    return true;
  }

  protected piece(event: Record<string, any>): void {
    const call = this.call;
    if (
      !call ||
      event.index !== call.index ||
      event.delta?.type !== "input_json_delta" ||
      typeof event.delta.partial_json !== "string" ||
      call.written >= WriteCallStream.MAX_CHARS
    ) {
      return;
    }
    call.text += call.redactor.write(event.delta.partial_json);
    if (!call.text || this.now() - call.since < WriteCallStream.MERGE_MILLIS) {
      return;
    }
    this.write(
      `${JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: call.index,
          delta: { type: "input_json_delta", partial_json: call.text },
        },
      })}\n`,
    );
    call.written += call.text.length;
    call.text = "";
    call.since = this.now();
  }
}
