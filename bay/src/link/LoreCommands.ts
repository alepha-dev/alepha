import { createHash } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { MachineAppOutcome } from "@lore/core/machine";
import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import type { CommandContext } from "./MachineLink.ts";

/**
 * Shared Lore command helpers: uploading command outcomes (`machineResult`),
 * finishing/acking commands, and streaming + verifying deploy/stack artifacts
 * from Lore's `machineArtifact` endpoint.
 */
export class LoreCommands {
  public static readonly MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
  public static readonly KEEP_ARTIFACTS = 5;

  /**
   * The waits between two sends of an outcome Lore did not take, about a
   * minute in all. Lore's storage has answered 500 for longer than its own
   * second of retries, and its route may not wait longer than 5 s.
   */
  public static readonly RESULT_RETRY_MILLIS = [
    1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
  ];

  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly retryMillis: readonly number[] =
    LoreCommands.RESULT_RETRY_MILLIS;

  /**
   * Upload a JSON outcome to Lore's `machineResult` endpoint, warning rather
   * than throwing when it fails so the command still acks.
   *
   * A 5xx, or no answer at all, is sent again for about a minute: Lore did not
   * store it, or its answer was lost, and so are a 408 and a 429, which ask
   * for it later. Any other 4xx is not. Lore takes one result per
   * command and answers a second one as it answers an unknown command, 404:
   * after a send that failed, that answer says an earlier send was stored.
   */
  public async uploadOutcome(
    api: CommandContext["api"],
    id: string,
    outcome: unknown,
    label = "a command's outcome",
  ): Promise<void> {
    const body = JSON.stringify(outcome);
    for (let attempt = 0; ; attempt++) {
      try {
        await api.machineResult({
          params: { id },
          body: {
            file: new File([body], "outcome.json", {
              type: "application/json",
            }),
          },
        });
        return;
      } catch (error) {
        const status = LoreCommands.statusOf(error);
        if (attempt > 0 && status === 404) {
          return;
        }
        const wait = this.retryMillis[attempt];
        if (!LoreCommands.sendAgain(status) || wait === undefined) {
          this.log.warn(`Could not upload ${label}`, {
            command: id,
            attempts: attempt + 1,
            error,
          });
          return;
        }
        this.log.debug(`Sending ${label} again in ${wait} ms`, {
          command: id,
          status,
        });
        await this.dateTime.wait(wait);
      }
    }
  }

  /**
   * Whether a send that failed with this status is worth sending again: no
   * answer, a 5xx, a timeout (408) or too many requests (429).
   */
  protected static sendAgain(status: number | undefined): boolean {
    return (
      status === undefined || status >= 500 || status === 408 || status === 429
    );
  }

  /** The HTTP status an error of the client carries; none when no answer came. */
  protected static statusOf(error: unknown): number | undefined {
    const status = (error as { status?: unknown } | undefined)?.status;
    return typeof status === "number" && status > 0 ? status : undefined;
  }

  /** Upload a command's outcome JSON, then send its terminal ack frame. */
  public async finish(
    id: string,
    context: CommandContext,
    outcome: MachineAppOutcome,
    label = "a command's outcome",
  ): Promise<void> {
    await this.uploadOutcome(context.api, id, outcome, label);
    context.ack(
      outcome.status,
      outcome.reason ? { reason: outcome.reason } : undefined,
    );
  }

  /**
   * Stream a deploy or stack artifact from Lore under `<root>/artifacts/`,
   * enforcing the 2 GiB cap and checking its SHA-256 digest before renaming
   * into place.
   */
  public async pullArtifact(
    root: string,
    id: string,
    sha256: string,
    context: CommandContext,
  ): Promise<string> {
    const dir = join(root, "artifacts");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dest = join(dir, `${sha256}.tar`);
    if (existsSync(dest)) return dest;
    context.ack("running", { step: "downloading" });
    const response = await context.api.machineArtifact.fetch({
      params: { id },
    });
    const announced = response.headers.get("x-artifact-sha256")?.toLowerCase();
    if (announced && announced !== sha256) {
      throw new AlephaError(
        `Lore serves an artifact of digest ${announced}, not the ${sha256} the command names`,
      );
    }
    const file = response.data as { stream: () => ReadableStream<Uint8Array> };
    const tmp = `${dest}.${process.pid}.part`;
    const hash = createHash("sha256");
    let size = 0;
    try {
      await pipeline(
        Readable.fromWeb(file.stream() as any),
        async function* (source) {
          for await (const chunk of source as AsyncIterable<Buffer>) {
            size += chunk.length;
            if (size > LoreCommands.MAX_ARTIFACT_BYTES)
              throw new AlephaError("the artifact is over 2 GiB");
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(tmp, { mode: 0o600 }),
      );
      context.ack("running", { step: "verifying" });
      const got = hash.digest("hex");
      if (got !== sha256)
        throw new AlephaError(
          `the artifact downloaded has digest ${got}, not ${sha256}`,
        );
      renameSync(tmp, dest);
    } finally {
      rmSync(tmp, { force: true });
    }
    return dest;
  }

  /** Keep only the newest cached artifacts under `<root>/artifacts/`. */
  public pruneArtifacts(
    root: string,
    keep = LoreCommands.KEEP_ARTIFACTS,
  ): void {
    const dir = join(root, "artifacts");
    if (!existsSync(dir)) return;
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".tar"))
      .map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const { f } of files.slice(keep))
      rmSync(join(dir, f), { force: true });
  }
}
