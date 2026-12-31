import type { StreamLike } from "./FileLike.ts";

/**
 * The streams Bun reads from a file on its own.
 *
 * `Bun.serve` sends a stream with the `content-length` its response declares
 * only when Bun produces that stream itself: one written in JavaScript goes
 * out chunked, and so does a file's stream once it is wrapped in another. A
 * disk file is therefore opened here, and the server asks {@link has} before
 * it wraps a body.
 *
 * @internal
 */
export class BunFileStreams {
  protected static readonly opened = new WeakSet<object>();

  /**
   * Whether this runtime has such streams.
   */
  public static get supported(): boolean {
    return typeof Bun !== "undefined";
  }

  /**
   * Open the bytes `[start, end)` of a file.
   */
  public static open(path: string, start: number, end: number): StreamLike {
    const stream = Bun.file(path).slice(start, end).stream();
    BunFileStreams.opened.add(stream);
    return stream as unknown as StreamLike;
  }

  /**
   * Whether a body is one of these streams, untouched.
   */
  public static has(body: unknown): boolean {
    return (
      typeof body === "object" &&
      body !== null &&
      BunFileStreams.opened.has(body)
    );
  }
}
