import { type NpmAnswer, NpmRegistry } from "../../src/api/index.ts";

/**
 * npm, as a spec says it is. A package it was not told of is missing.
 */
export class FakeNpmRegistry extends NpmRegistry {
  public readonly asked: Array<{ name: string; etag?: string }> = [];
  public readonly answers = new Map<string, NpmAnswer>();
  /**
   * Awaited before each answer: a spec holds npm back with it.
   */
  public gate: () => Promise<void> = async () => {};

  /**
   * A package whose versions came out a day apart from `2026-01-01`, the
   * last one being `latest`.
   */
  public publish(
    name: string,
    versions: string[],
    options: { repository?: string; etag?: string } = {},
  ): void {
    this.answers.set(name, {
      kind: "ok",
      latest: versions.at(-1)!,
      releases: versions.map((version, i) => ({
        version,
        at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
      })),
      ...options,
    });
  }

  public override async read(name: string, etag?: string): Promise<NpmAnswer> {
    this.asked.push({ name, ...(etag ? { etag } : {}) });
    await this.gate();
    const answer = this.answers.get(name) ?? { kind: "missing" };
    return answer.kind === "ok" && etag && answer.etag === etag
      ? { kind: "unchanged" }
      : answer;
  }
}
