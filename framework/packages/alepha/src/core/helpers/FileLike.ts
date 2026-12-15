import type { ZType } from "../providers/ZodProvider.ts";
import { z } from "../providers/ZodProvider.ts";

export interface FileLike {
  /**
   * Filename.
   * @default "file"
   */
  name: string;

  /**
   * Mandatory MIME type of the file.
   * @default "application/octet-stream"
   */
  type: string;

  /**
   * Size of the file in bytes.
   *
   * Always 0 for streams, as the size is not known until the stream is fully read.
   *
   * @default 0
   */
  size: number;

  /**
   * Last modified timestamp in milliseconds since epoch.
   *
   * Always the current timestamp for streams, as the last modified time is not known.
   * We use this field to ensure compatibility with File API.
   *
   * @default Date.now()
   */
  lastModified: number;

  /**
   * Returns a web `ReadableStream` of the file content.
   *
   * For streams, this is the original stream.
   */
  stream(): StreamLike;

  /**
   * Returns the file content as an ArrayBuffer.
   *
   * For streams, this reads the entire stream into memory.
   */
  arrayBuffer(): Promise<ArrayBuffer>;

  /**
   * Returns the file content as a string.
   *
   * For streams, this reads the entire stream into memory and converts it to a string.
   */
  text(): Promise<string>;

  /**
   * A FileLike over the bytes `[start, end)` of this one: half-open, like
   * `Blob.prototype.slice` and `Uint8Array.subarray`. Bounds are clamped to
   * `[0, size]`, and `end <= start` gives an empty file.
   *
   * Optional: only a source that can be read from an offset without reading
   * what precedes it offers it (a file on disk, bytes in memory). A one-shot
   * stream does not, and a server answering a `Range` request falls back to
   * the whole file for it.
   *
   * The framework's providers return a full `FileLike`. The return type is the
   * part a web `Blob` shares, so a browser `File` (whose `slice` returns a
   * `Blob`) is still a `FileLike`.
   */
  slice?(start?: number, end?: number): FileLikeSlice;

  // -- node specific fields --

  /**
   * Optional file path, if the file is stored on disk.
   *
   * This is not from the File API, but rather a custom field to indicate where the file is stored.
   */
  filepath?: string;
}

/**
 * The bounds {@link FileLike.slice} reads, clamped to `[0, size]` with `end`
 * never before `start`: a negative bound is 0, never counted from the end as
 * `Uint8Array.subarray` would.
 */
export const clampSliceBounds = (
  size: number,
  start = 0,
  end = Number.POSITIVE_INFINITY,
): [number, number] => {
  const from = Math.min(Math.max(0, Math.floor(start)), size);
  const to = Math.min(Math.max(from, Math.floor(end)), size);
  return [from, to];
};

/**
 * What {@link FileLike.slice} returns: the bytes of a range, readable like the
 * file they come from. A `Blob` is one, and so is every `FileLike`.
 */
export interface FileLikeSlice {
  type: string;
  size: number;
  stream(): StreamLike;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

/**
 * A schema describing a file field, i.e. one tagged `format: "binary"`.
 *
 * Documentation, not a constraint: zod has no distinct file schema, so this is
 * `ZType` and any schema satisfies it. {@link isTypeFile} is what actually
 * tells one apart, at runtime.
 */
export type FileSchema = ZType;

export const isTypeFile = (value: ZType): value is FileSchema => {
  // The format tag lives in zod's `.meta()`, read via `z.schema.format`: there
  // is no own `format` property to test for.
  //
  // Unwrapped first: `.optional()` wraps the schema in a ZodOptional whose own
  // `.meta()` is empty, so the tag sits inside it. Reading the wrapper made
  // `z.file().optional()` answer "not a file", and a field that is merely not
  // mandatory got decoded as text instead of materialised as bytes.
  return (
    !!value &&
    typeof value === "object" &&
    z.schema.format(z.schema.unwrap(value)) === "binary"
  );
};

/**
 * Whether a schema asks for the bytes rather than a file.
 *
 * The difference is what the handler receives, and it is the whole point:
 * `z.file()` yields a `FileLike`, which promises to be readable more than once
 * and therefore has to be kept in memory. `z.stream()` yields the bytes as they
 * arrive, once, so the ceiling stops being "what fits in RAM".
 */
export const isTypeStream = (value: ZType): value is StreamSchema => {
  // Unwrapped for the same reason as {@link isTypeFile}: an optional stream is
  // still a stream, and reading the wrapper's empty `.meta()` said otherwise.
  return (
    !!value &&
    typeof value === "object" &&
    z.schema.format(z.schema.unwrap(value)) === "stream"
  );
};

export const isFileLike = (value: any): value is FileLike => {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof value.name === "string" &&
    typeof value.type === "string" &&
    typeof value.size === "number" &&
    typeof value.stream === "function"
  );
};

// ---------------------------------------------------------------------------------------------------------------------

export type StreamLike = ReadableStream<Uint8Array>;

/**
 * A schema describing a streamed body. Same caveat as {@link FileSchema}: it
 * is `ZType`, so it documents intent rather than restricting anything.
 */
export type StreamSchema = ZType;
