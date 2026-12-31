import { Alepha, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { FileSystemProvider } from "alepha/system";
import { S3NetworkError, S3ServiceError } from "s3mini";
import { describe, it } from "vitest";

import {
  type S3Client,
  S3FileStorageProvider,
} from "../providers/S3FileStorageProvider.ts";

/**
 * Notes each wait and never spends it.
 */
class InstantClock extends DateTimeProvider {
  public readonly waits: number[] = [];

  public override async wait(
    ...[duration]: Parameters<DateTimeProvider["wait"]>
  ): Promise<void> {
    this.waits.push(this.duration(duration).asMilliseconds());
  }
}

/**
 * A storage that fails the next requests with the errors queued for them.
 */
class FailingClient {
  public readonly calls: string[] = [];
  public readonly stored: Uint8Array[] = [];
  public readonly failures: Record<string, Error[]> = {};

  protected answer<T>(call: string, value: T): T {
    this.calls.push(call);
    const error = this.failures[call]?.shift();
    if (error) throw error;
    return value;
  }

  public async putObject(_key: string, data: Uint8Array) {
    this.answer("put", undefined);
    this.stored.push(data);
  }

  public async getMultipartUploadId() {
    return this.answer("create", "upload-1");
  }

  public async uploadPart(
    _key: string,
    _uploadId: string,
    data: Uint8Array,
    partNumber: number,
  ) {
    const part = this.answer(`part ${partNumber}`, {
      partNumber,
      etag: `etag-${partNumber}`,
    });
    this.stored.push(data);
    return part;
  }

  public async completeMultipartUpload() {
    this.answer("complete", undefined);
  }

  public async abortMultipartUpload() {
    this.answer("abort", undefined);
  }
}

class FailingS3 extends S3FileStorageProvider {
  public readonly fake = new FailingClient();

  protected override getClient(): S3Client {
    return this.fake as unknown as S3Client;
  }
}

const internal = () =>
  new S3ServiceError("S3 returned 500 – InternalError", 500, "InternalError");

const MB = 1024 * 1024;

describe("S3FileStorageProvider upload retry", () => {
  const boot = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "warn" } })
      .with({ provide: DateTimeProvider, use: InstantClock })
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });
    const storage = alepha.inject(FailingS3);
    const files = alepha.inject(FileSystemProvider);
    const clock = alepha.inject(DateTimeProvider) as InstantClock;
    const logs = alepha.inject(MemoryDestinationProvider);
    await alepha.start();
    return {
      storage,
      client: storage.fake,
      clock,
      logs,
      known: () => files.createFile({ text: "hello", name: "a.txt" }),
      streamed: (size: number) =>
        files.createFile({
          stream: new Blob([new Uint8Array(size).fill(7)]).stream(),
          name: "a.bin",
          type: "application/octet-stream",
        }),
    };
  };

  it("sends a file of a known size again after a 500", async ({ expect }) => {
    const { storage, client, clock, logs, known } = await boot();
    client.failures.put = [internal(), internal()];

    await expect(storage.upload("docs", known(), "a.txt")).resolves.toBe(
      "a.txt",
    );

    expect(client.calls).toEqual(["put", "put", "put"]);
    expect(new TextDecoder().decode(client.stored[0])).toBe("hello");
    expect(clock.waits).toEqual([100, 300]);
    expect(logs.logs).toEqual([]);
  });

  it("sends the one part that failed again, and the stream once", async ({
    expect,
  }) => {
    const { storage, client, streamed } = await boot();
    client.failures["part 2"] = [internal()];
    client.failures.create = [internal()];
    client.failures.complete = [internal()];
    const size = 20 * MB;

    await storage.upload("docs", streamed(size), "a.bin");

    const parts = client.calls.filter((it) => it.startsWith("part"));
    expect(parts.slice(0, 3)).toEqual(["part 1", "part 2", "part 2"]);
    expect(new Set(parts).size).toBe(parts.length - 1);
    expect(client.stored.reduce((sum, it) => sum + it.length, 0)).toBe(size);
    expect(client.calls.slice(0, 2)).toEqual(["create", "create"]);
    expect(client.calls.slice(-2)).toEqual(["complete", "complete"]);
    expect(client.calls).not.toContain("abort");
  });

  it("waits no longer for a streamed upload than for one request", async ({
    expect,
  }) => {
    const { storage, client, clock, streamed } = await boot();
    client.failures["part 1"] = [internal(), internal()];
    client.failures["part 2"] = [internal(), internal()];

    await expect(
      storage.upload("docs", streamed(20 * MB), "a.bin"),
    ).rejects.toThrow("Upload failed: S3 returned 500 – InternalError");

    expect(clock.waits).toEqual([100, 300, 900]);
    expect(client.calls.at(-1)).toBe("abort");
  });

  it("tries again when the connection fails, as Node, Bun and s3mini name it", async ({
    expect,
  }) => {
    const { storage, client, known } = await boot();
    client.failures.put = [
      new S3NetworkError("S3 network error: ENOTFOUND", "ENOTFOUND"),
      new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }),
      Object.assign(new TypeError("closed"), { code: "ECONNRESET" }),
    ];

    await storage.upload("docs", known(), "a.txt");

    expect(client.calls).toHaveLength(4);
  });

  it("does not try a 4xx again", async ({ expect }) => {
    const { storage, client, clock, known, streamed } = await boot();
    const refused = () =>
      new S3ServiceError("S3 returned 403 – AccessDenied", 403, "AccessDenied");
    client.failures.put = [refused()];
    client.failures["part 1"] = [refused()];

    await expect(storage.upload("docs", known(), "a.txt")).rejects.toThrow(
      "Upload failed: S3 returned 403 – AccessDenied",
    );
    await expect(
      storage.upload("docs", streamed(20 * MB), "a.bin"),
    ).rejects.toThrow("Upload failed: S3 returned 403 – AccessDenied");

    expect(client.calls).toEqual(["put", "create", "part 1", "abort"]);
    expect(clock.waits).toEqual([]);
  });

  it("gives up after four tries, with the error it always threw and no log of its own", async ({
    expect,
  }) => {
    const { storage, client, clock, logs, known } = await boot();
    client.failures.put = Array.from({ length: 10 }, internal);

    const error = await storage
      .upload("docs", known(), "a.txt")
      .catch((it: unknown) => it);

    expect(error).toBeInstanceOf(AlephaError);
    expect(error).toMatchObject({
      message: "Upload failed: S3 returned 500 – InternalError",
      cause: { status: 500 },
    });
    expect(client.calls).toHaveLength(4);
    expect(clock.waits).toEqual([100, 300, 900]);
    expect(logs.logs).toEqual([]);
  });
});
