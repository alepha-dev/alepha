import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { NpmRegistry } from "../src/api/index.ts";

/**
 * npm's side of the wire: what it was asked, and the answer it is given.
 */
class WireRegistry extends NpmRegistry {
  public readonly asked: Array<{
    path: string;
    headers: Record<string, string>;
  }> = [];
  public answer: () => Response | Promise<Response> = () =>
    new Response(null, { status: 500 });
  /**
   * A smaller limit than npm's, for a document that never ends.
   */
  public limit?: number;

  protected override get maxBytes(): number {
    return this.limit ?? super.maxBytes;
  }

  protected override async get(path: string, headers: Record<string, string>) {
    this.asked.push({ path, headers });
    return this.answer();
  }
}

describe("NpmRegistry (#Q6632)", () => {
  const boot = (answer: WireRegistry["answer"]) => {
    const registry = Alepha.create().inject(WireRegistry);
    registry.answer = answer;
    return registry;
  };

  it("keeps the stable versions npm still lists, with their dates", async ({
    expect,
  }) => {
    const registry = boot(() =>
      Response.json(
        {
          "dist-tags": { latest: "1.1.0", next: "2.0.0-rc.1" },
          versions: { "1.0.0": {}, "1.1.0": {}, "2.0.0-rc.1": {} },
          time: {
            created: "2026-01-01T00:00:00.000Z",
            modified: "2026-05-01T00:00:00.000Z",
            "1.0.0": "2026-01-01T00:00:00.000Z",
            // Unpublished since.
            "1.0.1": "2026-02-01T00:00:00.000Z",
            "1.1.0": "2026-03-01T00:00:00.000Z",
            "2.0.0-rc.1": "2026-04-01T00:00:00.000Z",
          },
          repository: {
            type: "git",
            url: "git+https://github.com/acme/ui.git",
          },
        },
        { headers: { etag: '"abc"' } },
      ),
    );
    expect(await registry.read("@acme/ui")).toEqual({
      kind: "ok",
      latest: "1.1.0",
      repository: "acme/ui",
      etag: '"abc"',
      releases: [
        { version: "1.1.0", at: "2026-03-01T00:00:00.000Z" },
        { version: "1.0.0", at: "2026-01-01T00:00:00.000Z" },
      ],
    });
    expect(registry.asked[0]!.path).toBe("/@acme%2fui");
    expect(registry.asked[0]!.headers).not.toHaveProperty("if-none-match");
  });

  it("reads every way a repository is written", async ({ expect }) => {
    for (const repository of [
      "acme/ui",
      "github:acme/ui",
      "https://github.com/acme/ui",
      "git+ssh://git@github.com/acme/ui.git",
      "git@github.com:acme/ui.git#main",
      { url: "https://github.com/acme/ui/tree/main/packages/ui" },
    ]) {
      const registry = boot(() =>
        Response.json({ "dist-tags": { latest: "1.0.0" }, repository }),
      );
      expect(await registry.read("ui"), JSON.stringify(repository)).toEqual({
        kind: "ok",
        latest: "1.0.0",
        repository: "acme/ui",
        releases: [],
      });
    }
  });

  it("sends the etag, and tells apart what npm answers", async ({ expect }) => {
    for (const [status, kind] of [
      [304, "unchanged"],
      [404, "missing"],
      [429, "limited"],
      [500, "failed"],
    ] as const) {
      const registry = boot(() => new Response(null, { status }));
      expect(await registry.read("react", '"abc"')).toMatchObject({ kind });
      expect(registry.asked[0]!.headers["if-none-match"]).toBe('"abc"');
    }
  });

  it("lets the event loop turn while it reads a large document, received at once (#Q6658)", async ({
    expect,
  }) => {
    const versions = Object.fromEntries(
      Array.from({ length: 4000 }, (_, i) => [
        `1.0.${i}`,
        { description: "x".repeat(2000) },
      ]),
    );
    const bytes = new TextEncoder().encode(
      JSON.stringify({ versions, "dist-tags": { latest: "1.0.3999" } }),
    );
    const registry = boot(() => new Response(bytes));

    let turns = 0;
    const clock = setInterval(() => turns++, 1);
    const answer = await registry
      .read("ui")
      .finally(() => clearInterval(clock));

    expect(answer).toMatchObject({ kind: "ok", latest: "1.0.3999" });
    // One turn is owed every `TURN_BYTES`; a busy machine may skip some.
    const owed = Math.floor(bytes.length / NpmRegistry.TURN_BYTES);
    expect(owed).toBeGreaterThan(25);
    expect(turns).toBeGreaterThan(owed / 4);
  });

  it("answers failed for a timeout or a broken document", async ({
    expect,
  }) => {
    for (const answer of [
      () => Promise.reject(new DOMException("timed out", "TimeoutError")),
      () => new Response("{"),
      () => Response.json({}),
    ]) {
      expect(await boot(answer).read("react")).toMatchObject({
        kind: "failed",
      });
    }
  });

  it("stops reading an endless document at its limit, and answers failed", async ({
    expect,
  }) => {
    const chunk = new Uint8Array(256 * 1024).fill(32);
    let sent = 0;
    let cancelled = false;
    const registry = boot(
      () =>
        new Response(
          new ReadableStream({
            pull: (controller) => {
              sent += chunk.length;
              controller.enqueue(chunk);
            },
            cancel: () => {
              cancelled = true;
            },
          }),
        ),
    );
    registry.limit = 2 * 1024 * 1024;

    expect(await registry.read("react")).toEqual({
      kind: "failed",
      reason: "npm's answer is too large",
    });
    expect(cancelled).toBe(true);
    // Up to the limit, and no more than what the stream had ready past it.
    expect(sent).toBeGreaterThan(registry.limit);
    expect(sent).toBeLessThanOrEqual(registry.limit + 3 * chunk.length);
  });

  it("never asks for a name that breaks npm's rule", async ({ expect }) => {
    const registry = boot(() => Response.json({}));
    for (const name of [
      "../-/user/token",
      ".hidden",
      "a/b",
      "@acme/../x",
      "react?write=true",
      "react#x",
      "a b",
      "",
      "a".repeat(215),
    ]) {
      await expect(registry.read(name), name).rejects.toThrow(
        "Not an npm package name",
      );
    }
    expect(registry.asked).toEqual([]);
  });
});
