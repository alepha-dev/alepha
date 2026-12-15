import { $inject, AlephaError, z } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { HttpClient, isHttpError } from "alepha/server";
import { FileSystemProvider } from "alepha/system";

import { LoreClientService } from "./LoreClientService.ts";

/**
 * Sends a packed artifact to a Lore instance without ever holding it.
 *
 * ## ⚠️ Why this is not `$client`
 *
 * Every other call in this package goes through `$client<SomeController>()`,
 * which checks the call against the endpoint that will answer it. This one
 * cannot, and the reason is memory rather than taste: `HttpClient.body()`
 * builds a `FormData` for a multipart action and materialises a `FileLike`
 * through `new File([await value.arrayBuffer()], ...)`. That reads the whole
 * tarball into the CLI's heap, which is precisely what a CI runner packing a
 * large app cannot afford and what this quest was written to avoid.
 *
 * A `Blob` would be appended by reference and streamed - but a lazily-read
 * `Blob` over a path is `node:fs`'s `openAsBlob`, which is not a seam this
 * package has and not something every runtime it may run on provides.
 *
 * So the multipart message is composed here, as a stream, over
 * `FileSystemProvider.readFileStream`. Peak memory is one chunk.
 *
 * **The cost is real and worth naming**: the endpoint is addressed by PATH, so
 * a renamed route answers an older CLI with a 404 rather than failing
 * typecheck. Same class of promise as the action names `QualityController`
 * documents, one level lower.
 */
export class ArtifactUploader {
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly http = $inject(HttpClient);
  protected readonly client = $inject(LoreClientService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly log = $logger();

  /**
   * How long to wait before each retry of a push Lore could not take, in
   * milliseconds. Three retries, thirty-five seconds in all.
   *
   * ## Why a push retries at all (#Q2633)
   *
   * `Deploy latest` went red on half its runs with "Internal Server Error",
   * and every one was a D1 read stalling past the 5 s budget the framework
   * puts on a Worker: Lore answered 503, and production masks every 5xx
   * message. Nothing was wrong with the push, the database was slow for a
   * few seconds.
   *
   * ⚠️ **Safe because a push is idempotent**, and only because of that.
   * Identical bytes under the same key answer `stored: false`, so a retry
   * after a write that committed once its budget had already expired (D1 has
   * no abort) is recognised rather than refused as a conflicting tag.
   *
   * Overridden by a spec subclass, so a retry is exercised without sleeping.
   */
  protected readonly retryDelays: number[] = [5_000, 10_000, 20_000];

  /**
   * The statuses that mean "not now" rather than "no": a 503 from the D1
   * budget, or a 502/504/520-527/530 from Cloudflare in front of the Worker.
   * A 500 is a bug and a 4xx is a refusal, and retrying either would only
   * repeat it.
   */
  protected static readonly TRANSIENT = [
    502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530,
  ];

  protected static readonly TRANSIENT_CODES = new Set([
    "ECONNRESET",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "EPIPE",
    "ENOTFOUND",
    "EAI_AGAIN",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_SOCKET",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
  ]);

  /**
   * What comes back. A hand-written shape, and the only one in this package.
   *
   * It exists for the same reason the transport does: the typed client would
   * have given this for free and cannot be used here. Kept to the four fields
   * the command prints, so the surface that can drift is as small as the job
   * allows - and `.loose()`, so a Lore that starts answering with more does
   * not break a CLI that wants less.
   */
  protected static readonly RESPONSE = z
    .object({
      artifact: z
        .object({
          app: z.string(),
          tag: z.string(),
          runtime: z.string(),
          sha256: z.string(),
          size: z.integer(),
        })
        .loose(),
      stored: z.boolean(),
      /**
       * The quest set Lore now keeps for the pushed commit (#E154). Absent
       * from an older Lore, or when no quests were sent.
       */
      quests: z
        .object({ count: z.integer(), complete: z.boolean() })
        .loose()
        .optional(),
      /**
       * The set of the commits that touched the app's paths (#Q3868).
       * Absent from an older Lore, or when the app declares none.
       */
      appQuests: z
        .object({ count: z.integer(), complete: z.boolean() })
        .loose()
        .optional(),
      /**
       * The recorded shas Lore asks this clone about (#Q5186). Absent from
       * an older Lore.
       */
      pending: z.array(z.string()).optional(),
    })
    .loose();

  /**
   * Push the tarball at `archivePath` into a project's registry.
   */
  public async upload(input: ArtifactUploadInput): Promise<ArtifactUploaded> {
    const fields: Record<string, string> = {
      app: this.field("app", input.app),
      tag: this.field("tag", input.tag),
    };
    if (input.commitSha) {
      fields.commitSha = this.field("commitSha", input.commitSha);
    }
    if (input.force) {
      fields.force = "true";
    }
    // Not through `field()`: a JSON document carries quotes by nature. It is
    // one line (the pusher re-serialises it), and a part body ends only at the
    // boundary, so a quote cannot break the message.
    if (input.manifest) {
      fields.manifest = input.manifest;
    }
    // The quests the commit's history references (#E154): JSON, one line,
    // sent before `file` like `manifest`. An older Lore ignores the field.
    if (input.quests) {
      fields.quests = input.quests;
    }
    // The same, for the commits that touched the app's paths (#Q3868).
    if (input.appQuests) {
      fields.appQuests = input.appQuests;
    }
    if (input.dirty !== undefined) {
      fields.dirty = input.dirty ? "true" : "false";
    }
    // The branch and the repository's default one (#Q4234): on the default
    // branch, the quests an automation built that the history names
    // complete. An older Lore ignores both.
    if (input.branch) {
      fields.branch = this.field("branch", input.branch);
    }
    if (input.defaultBranch) {
      fields.defaultBranch = this.field("defaultBranch", input.defaultBranch);
    }

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send(input, fields);
      } catch (error) {
        const delay = this.retryDelays[attempt];
        const transientHttp =
          isHttpError(error) &&
          ArtifactUploader.TRANSIENT.includes(error.status);
        const transientNetwork = this.isTransientNetworkError(error);
        if (delay === undefined || (!transientHttp && !transientNetwork)) {
          throw error;
        }
        const reason = isHttpError(error)
          ? `HTTP ${error.status}`
          : error instanceof Error
            ? error.message
            : String(error);
        this.log.warn(
          `Artifact push failed (${reason}), retrying in ${delay / 1000}s (${attempt + 1}/${this.retryDelays.length})`,
        );
        await this.dateTime.wait(delay);
      }
    }
  }

  /**
   * Whether `error` is a transient network transport failure (e.g. fetch
   * `TypeError` or a socket reset/timeout code), never a local filesystem
   * error (`ENOENT`, `EACCES`), an `AbortError`, or an `AlephaError`.
   */
  protected isTransientNetworkError(error: unknown): boolean {
    if (
      !(error instanceof Error) ||
      error.name === "AbortError" ||
      error instanceof AlephaError ||
      isHttpError(error)
    ) {
      return false;
    }
    if (error instanceof TypeError) {
      return true;
    }
    const cause = (error as { cause?: unknown }).cause;
    const code =
      (error as { code?: unknown }).code ??
      (cause && typeof cause === "object"
        ? (cause as { code?: unknown }).code
        : undefined);
    return (
      typeof code === "string" && ArtifactUploader.TRANSIENT_CODES.has(code)
    );
  }

  /**
   * One attempt: the message composed and sent.
   *
   * ⚠️ The file streams are opened HERE, per attempt, and never shared. A
   * failed attempt has already drained them, and a retry over a spent stream
   * would send an empty file part that the server reads as "the artifact is
   * empty".
   */
  protected async send(
    input: ArtifactUploadInput,
    fields: Record<string, string>,
  ): Promise<ArtifactUploaded> {
    // Random enough that it cannot occur inside a gzip stream by accident, and
    // long enough that it cannot be produced by one on purpose either. The
    // parts are never scanned for it here - that is the receiver's job - so a
    // collision would corrupt the message silently, which is the one failure
    // mode a boundary has.
    const boundary = `----alepha-artifact-${this.crypto.randomUUID()}`;
    const stream = await this.fs.readFileStream(input.archivePath);

    const res = await this.http.fetch(
      `${this.client.hostname()}/api/projects/${input.projectId}/artifacts`,
      {
        method: "POST",
        headers: {
          authorization: await this.client.authorization(),
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        // A stream body needs `duplex: "half"` on undici, and the DOM lib's
        // `RequestInit` has no such field - it is a fetch extension, not a
        // spec type. Without it node refuses the request outright.
        duplex: "half",
        body: this.body(boundary, fields, input.filename, stream, {
          assets: input.assets,
          schema: input.schema,
          commits: input.commits,
          appCommits: input.appCommits,
        }),
        schema: { response: ArtifactUploader.RESPONSE },
      } as never,
    );

    return res.data as ArtifactUploaded;
  }

  /**
   * The multipart message, as a stream.
   *
   * A pull-driven `ReadableStream` over an async generator: the scalar parts
   * are a few hundred bytes, the file part is forwarded chunk by chunk, and
   * nothing is ever concatenated. Pull rather than push, so the generator only
   * reads from disk as fast as the socket drains it - which is the whole
   * point, since a push loop would read the file at memory speed and buffer
   * the difference.
   *
   * ⚠️ Hand-built rather than `ReadableStream.from`. That helper exists on
   * node but is not in the DOM lib's type for `ReadableStream`, so using it
   * costs a cast that would also hide its absence anywhere it is missing.
   */
  protected body(
    boundary: string,
    fields: Record<string, string>,
    filename: string,
    file: AsyncIterable<unknown>,
    extras: ArtifactUploadExtras = {},
  ): ReadableStream<Uint8Array> {
    const chunks = this.chunks(boundary, fields, filename, file, extras);
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await chunks.next();
        if (next.done) {
          controller.close();
          return;
        }
        controller.enqueue(next.value);
      },
      async cancel(reason) {
        // An abandoned request must close the file handle behind the
        // generator, and only `return()` runs its `finally`.
        await chunks.return(reason);
      },
    });
  }

  protected async *chunks(
    boundary: string,
    fields: Record<string, string>,
    filename: string,
    file: AsyncIterable<unknown>,
    { assets, schema, commits, appCommits }: ArtifactUploadExtras = {},
  ): AsyncGenerator<Uint8Array> {
    const encoder = new TextEncoder();

    for (const [name, value] of Object.entries(fields)) {
      yield encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      );
    }

    yield* this.filePart(boundary, "file", filename, file);

    // The asset list (#Q3381), JSON, as a file part: a site's list runs to
    // hundreds of kilobytes, past what a text field should carry.
    if (assets) {
      yield* this.filePart(
        boundary,
        "assets",
        "assets.json",
        [encoder.encode(assets)],
        "application/json",
      );
    }

    // The newest Drizzle snapshot per dialect (#Q3542), JSON, for Lore to
    // tell a rollback whether an older build fits the live schema.
    if (schema) {
      yield* this.filePart(
        boundary,
        "schema",
        "schema.json",
        [encoder.encode(schema)],
        "application/json",
      );
    }

    // The shas the quest walk read (#E154), a JSON array: a first push walks
    // the whole history, past what a text field should carry.
    if (commits) {
      yield* this.filePart(
        boundary,
        "commits",
        "commits.json",
        [encoder.encode(commits)],
        "application/json",
      );
    }

    // The shas the app's own walk read (#Q3868): the same part, for the
    // commits that touched its paths.
    if (appCommits) {
      yield* this.filePart(
        boundary,
        "appCommits",
        "app-commits.json",
        [encoder.encode(appCommits)],
        "application/json",
      );
    }

    yield encoder.encode(`--${boundary}--\r\n`);
  }

  /**
   * One file part, header and body, closed with its own CRLF.
   *
   * One helper for every part: two copies of a multipart preamble is how a boundary ends up written one way in one place and
   * another way in the other, and a malformed message shows up as "the server
   * says the file is missing".
   */
  protected async *filePart(
    boundary: string,
    name: string,
    filename: string,
    file: AsyncIterable<unknown> | Iterable<Uint8Array>,
    contentType = "application/gzip",
  ): AsyncGenerator<Uint8Array> {
    const encoder = new TextEncoder();

    yield encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
    );

    for await (const chunk of file) {
      yield chunk instanceof Uint8Array
        ? chunk
        : new Uint8Array(chunk as ArrayBufferLike);
    }

    yield encoder.encode("\r\n");
  }

  /**
   * A scalar part's value, refused if it could not be one.
   *
   * ⚠️ This is a TRANSPORT check, not a copy of the server's rules. A quote or
   * a newline inside an unquoted form field ends the field or the part, so a
   * tag containing one would compose a message that says something other than
   * what the caller asked - and would do it silently. What an app name and a
   * tag may actually contain is Lore's to decide, and it answers 400 for the
   * rest.
   */
  protected field(name: string, value: string): string {
    if (/["\r\n]/.test(value)) {
      throw new AlephaError(
        `Invalid --${name} "${value}": a quote or a line break cannot travel in a form field.`,
      );
    }
    return value;
  }
}

export interface ArtifactUploadInput {
  projectId: number;
  app: string;
  tag: string;
  commitSha?: string;
  force?: boolean;
  /**
   * The build's `manifest.json`, one line, sent ahead of the archive so Lore
   * reads it instead of inflating the archive (#Q2681).
   */
  manifest?: string;
  /**
   * Absolute path to the archive produced by `alepha pack`.
   */
  archivePath: string;
  /**
   * The name the part carries. Cosmetic on the receiving side - the runtime
   * comes from the manifest inside the archive and never from this - but it is
   * what a server-side log names.
   */
  filename: string;

  /**
   * The asset list, JSON (#Q3381): sent as the `assets` part when present.
   * An older Lore ignores the part, so sending it is always safe.
   */
  assets?: string;

  /**
   * The newest Drizzle `snapshot.json` of each dialect, JSON (#Q3542): sent
   * as the `schema` part when present. An older Lore ignores the part.
   */
  schema?: string;

  /**
   * The quest set part (#E154), JSON: `{ version: 1, base?, numbers,
   * complete }`. Sent only with a commit.
   */
  quests?: string;

  /**
   * The shas the quest walk read, a JSON array (#E154): sent as the
   * `commits` part when present.
   */
  commits?: string;

  /**
   * The app's own quest set part (#Q3868), JSON: `{ version: 1, paths,
   * base?, numbers, complete }`, for the commits that touched the paths
   * `.alepha/lore.json` declares for it.
   */
  appQuests?: string;

  /**
   * The shas that walk read, a JSON array: sent as the `appCommits` part.
   */
  appCommits?: string;

  /**
   * Tracked changes in the working tree (#E154). Absent when git could not
   * say.
   */
  dirty?: boolean;

  /**
   * The branch pushed, and the repository's default branch (#Q4234).
   */
  branch?: string;
  defaultBranch?: string;
}

/**
 * The optional JSON parts sent after the archive.
 */
export interface ArtifactUploadExtras {
  assets?: string;
  schema?: string;
  commits?: string;
  appCommits?: string;
}

export interface ArtifactUploaded {
  artifact: {
    app: string;
    tag: string;
    runtime: string;
    sha256: string;
    size: number;
  };
  /**
   * False when Lore already held these exact bytes, which is a success.
   */
  stored: boolean;
  /**
   * The full quest set Lore keeps for the commit (#E154).
   */
  quests?: { count: number; complete: boolean };
  /**
   * The set of the commits that touched the app's paths (#Q3868).
   */
  appQuests?: { count: number; complete: boolean };
  /**
   * The shas recorded on done quests that the commit's set lacks, for the
   * pusher to test against its history (#Q5186).
   */
  pending?: string[];
}
