import { AlephaError } from "alepha";

import { CodeDependencyReader } from "./CodeDependencyReader.ts";
import { LockfileParser } from "./LockfileParser.ts";
import { NpmDocumentReader } from "./NpmDocumentReader.ts";
import { type NpmRelease, NpmVersions } from "./NpmVersions.ts";

/**
 * What npm says of one package (#E270), read from its full document: the
 * short one carries neither the dates nor the source repository.
 *
 * A service of its own, and the seam a spec substitutes: nothing reaches npm
 * from one.
 */
export class NpmRegistry {
  public static readonly URL = "https://registry.npmjs.org";
  /**
   * A document weighs up to 69 MB (`@prisma/client`, `drizzle-orm`), so it is
   * given time and room.
   */
  public static readonly TIMEOUT_MILLIS = 60_000;
  public static readonly MAX_BYTES = 128 * 1024 * 1024;
  public static readonly MAX_RELEASES = 3000;
  /**
   * How much of a document is read before the event loop turns: a few
   * milliseconds, on a busy server too.
   */
  public static readonly TURN_BYTES = 256 * 1024;

  /**
   * One package. `etag` is the last answer's: npm then says `unchanged`
   * without sending the document again.
   */
  public async read(name: string, etag?: string): Promise<NpmAnswer> {
    if (!CodeDependencyReader.isPackageName(name)) {
      throw new AlephaError("Not an npm package name");
    }
    try {
      const response = await this.get(`/${name.replace("/", "%2f")}`, {
        accept: "application/json",
        ...(etag ? { "if-none-match": etag } : {}),
      });
      if (response.ok) {
        return this.digest(
          await this.document(response),
          response.headers.get("etag") ?? undefined,
        );
      }
      await response.body?.cancel().catch(() => {});
      if (response.status === 304) return { kind: "unchanged" };
      if (response.status === 404) return { kind: "missing" };
      return {
        kind: response.status === 429 ? "limited" : "failed",
        reason: `npm answered ${response.status}`,
      };
    } catch (error) {
      return {
        kind: "failed",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  protected get(
    path: string,
    headers: Record<string, string>,
  ): Promise<Response> {
    return globalThis.fetch(`${NpmRegistry.URL}${path}`, {
      headers,
      signal: AbortSignal.timeout(NpmRegistry.TIMEOUT_MILLIS),
    });
  }

  /**
   * What a document may weigh. A spec asks for less: reading 128 MB byte by
   * byte takes seconds under coverage.
   */
  protected get maxBytes(): number {
    return NpmRegistry.MAX_BYTES;
  }

  /**
   * The fields Lore reads of npm's answer, taken as it arrives.
   *
   * ⚠️ Awaiting the body is not enough for the event loop to turn: bytes that
   * are here already are handed over without it.
   */
  protected async document(response: Response): Promise<unknown> {
    const document = new NpmDocumentReader();
    let size = 0;
    let sinceTurn = 0;
    const reader = response.body?.getReader();
    try {
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > this.maxBytes) {
          throw new AlephaError("npm's answer is too large");
        }
        for (let at = 0; at < value.length; at += NpmRegistry.TURN_BYTES) {
          const part = value.subarray(at, at + NpmRegistry.TURN_BYTES);
          document.push(part);
          sinceTurn += part.length;
          if (sinceTurn >= NpmRegistry.TURN_BYTES) {
            sinceTurn = 0;
            await this.turn();
          }
        }
      }
    } catch (error) {
      await reader?.cancel().catch(() => {});
      throw error;
    }
    // Sorting what is kept takes a few milliseconds more: a turn each.
    await this.turn();
    const kept = document.finish();
    await this.turn();
    return kept;
  }

  protected turn(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /**
   * Keeps the few fields Lore reads. `time` also holds `created`, `modified`
   * and versions since unpublished: only what `versions` still lists counts.
   */
  protected digest(document: unknown, etag: string | undefined): NpmAnswer {
    const {
      "dist-tags": tags,
      versions,
      time,
      repository,
    } = (document ?? {}) as Record<string, unknown>;
    const latest = (tags as Record<string, unknown> | undefined)?.latest;
    if (typeof latest !== "string" || !LockfileParser.isVersion(latest)) {
      return { kind: "failed", reason: "npm named no latest version" };
    }
    const published = versions && typeof versions === "object" ? versions : {};
    const releases = Object.entries((time ?? {}) as Record<string, unknown>)
      .filter(
        (it): it is [string, string] =>
          typeof it[1] === "string" &&
          !Number.isNaN(Date.parse(it[1])) &&
          LockfileParser.isVersion(it[0]) &&
          NpmVersions.isStable(it[0]) &&
          Object.hasOwn(published, it[0]),
      )
      .map(([version, at]) => ({ version, at }))
      .sort((a, b) => NpmVersions.compare(b.version, a.version))
      .slice(0, NpmRegistry.MAX_RELEASES);
    const source = this.sourceOf(repository);
    return {
      kind: "ok",
      latest,
      releases,
      ...(source ? { repository: source } : {}),
      ...(etag && etag.length <= 200 ? { etag } : {}),
    };
  }

  /**
   * `owner/name`, from any of the ways a `package.json` writes its
   * repository.
   */
  protected sourceOf(repository: unknown): string | undefined {
    const url =
      typeof repository === "string"
        ? repository
        : (repository as { url?: unknown } | null | undefined)?.url;
    if (typeof url !== "string") return undefined;
    const path = url
      .replace(/^[a-z+]+:\/\/(?:[^@/]+@)?[^/]+\//i, "")
      .replace(/^git@[^:]+:/, "")
      .replace(/^(?:github|gitlab|bitbucket):/, "")
      .replace(/[#?].*$/, "")
      .replace(/\.git$/, "");
    return /^[\w.-]+\/[\w.-]+/.exec(path)?.[0].slice(0, 200);
  }
}

export type NpmAnswer =
  | {
      kind: "ok";
      latest: string;
      repository?: string;
      /**
       * Stable versions, newest first.
       */
      releases: NpmRelease[];
      etag?: string;
    }
  | { kind: "unchanged" }
  | { kind: "missing" }
  /**
   * `limited`: npm asked to slow down, so the caller stops asking.
   */
  | { kind: "failed" | "limited"; reason: string };
