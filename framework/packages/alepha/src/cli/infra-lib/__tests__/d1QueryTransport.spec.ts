import { describe, it } from "vitest";

import { CloudflareProvisionClient } from "../services/CloudflareProvisionClient.ts";

/**
 * The transport half of #1514: what actually goes over the wire when a
 * migration is applied.
 *
 * ⚠️ **There are TWO endpoints and they are not interchangeable.** Measured
 * 2026-09-07 against a real D1, one drizzle table rebuild, one five-row
 * CASCADE child:
 *
 * | endpoint | child rows after |
 * | --- | --- |
 * | `POST .../query` | **0 of 5** |
 * | the `.../import` flow | **5 of 5** |
 *
 * So `/query` voids `PRAGMA foreign_keys=OFF` exactly as
 * `wrangler d1 migrations apply` does - the thing that destroyed 2434 rows
 * across five tables. `d1Query` is for the bookkeeping (what `--command`
 * uses); `d1Import` is for a migration file (what `--file` uses).
 *
 * `d1MigrationsApply.spec.ts` covers discovery, ordering and which of the two
 * each statement takes. This file covers the requests themselves, made by
 * `CloudflareProvisionClient`, the one transport the CLI and Lore share since
 * `CloudflareApi` was deleted (#Q2614).
 */
describe("the D1 query transport", () => {
  const capture = (result: unknown = []) => {
    const calls: Array<{ url: string; method?: string; body?: any }> = [];
    const original = globalThis.fetch;

    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      // `RequestInit["body"]` is a union wide enough to include a stream; the
      // client only ever sends a JSON string, so narrowing is the honest read.
      const body = typeof init.body === "string" ? init.body : undefined;
      calls.push({
        url: String(url),
        method: init.method,
        body: body ? JSON.parse(body) : undefined,
      });
      return new Response(
        JSON.stringify({ success: true, result, errors: [] }),
      );
    }) as typeof globalThis.fetch;

    const api = new CloudflareProvisionClient({
      apiToken: "test-token",
      accountId: "acct-1",
    });

    return { api, calls, restore: () => (globalThis.fetch = original) };
  };

  it("posts to the account's database query endpoint", async ({ expect }) => {
    const { api, calls, restore } = capture();
    try {
      await api.d1Query("db-uuid-1", "SELECT 1;");
    } finally {
      restore();
    }

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-uuid-1/query",
    );
    expect(calls[0].method).toBe("POST");
  });

  it("uploads a migration file and polls the import to completion", async ({
    expect,
  }) => {
    // wrangler's own `--file` flow, step for step: init with the md5, upload
    // if D1 does not already hold it, ingest, poll. The `etag` the upload
    // answers has to match, or the bytes about to be ingested are not the
    // bytes we meant to run.
    const { api, calls, restore } = capture({});
    let uploadedEtag: string | undefined;
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      const target = String(url);
      if (target.startsWith("https://upload.example/")) {
        uploadedEtag = target.split("/").pop();
        return new Response(null, {
          status: 200,
          headers: { etag: `"${uploadedEtag}"` },
        });
      }
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      calls.push({ url: target, method: init.method, body });
      const result =
        body.action === "init"
          ? { upload_url: `https://upload.example/${body.etag}`, filename: "f" }
          : body.action === "ingest"
            ? { status: "importing", at_bookmark: "b1" }
            : { status: "complete" };
      return new Response(
        JSON.stringify({ success: true, result, errors: [] }),
      );
    }) as typeof globalThis.fetch;

    try {
      await api.d1Import("db-uuid-1", "PRAGMA foreign_keys=OFF;");
    } finally {
      globalThis.fetch = original;
      restore();
    }

    expect(calls.map((it) => it.body.action)).toEqual([
      "init",
      "ingest",
      "poll",
    ]);
    expect(calls[0].url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-uuid-1/import",
    );
    expect(uploadedEtag).toBe(calls[0].body.etag);
  });

  it("refuses when the uploaded bytes are not the bytes it meant to run", async ({
    expect,
  }) => {
    const { api, restore } = capture({});
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (String(url).startsWith("https://upload.example/")) {
        return new Response(null, {
          status: 200,
          headers: { etag: '"not-the-same"' },
        });
      }
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      return new Response(
        JSON.stringify({
          success: true,
          result:
            body.action === "init"
              ? { upload_url: "https://upload.example/x", filename: "f" }
              : { status: "complete" },
          errors: [],
        }),
      );
    }) as typeof globalThis.fetch;

    try {
      await expect(api.d1Import("db-uuid-1", "SELECT 1;")).rejects.toThrow(
        /did not upload intact/,
      );
    } finally {
      globalThis.fetch = original;
      restore();
    }
  });

  it("treats an init that answers complete as nothing left to do", async ({
    expect,
  }) => {
    // ⚠️ Measured: D1 keys an import by md5, so a file it has already ingested
    // comes back `complete` from `init` with no `filename` - and an `ingest`
    // after that answers "Invalid property: filename => Required", which reads
    // as a malformed request rather than as "there was nothing to do".
    const { api, restore } = capture({});
    const seen: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      seen.push(String(body.action));
      return new Response(
        JSON.stringify({
          success: true,
          result: { status: "complete" },
          errors: [],
        }),
      );
    }) as typeof globalThis.fetch;

    try {
      await api.d1Import("db-uuid-1", "SELECT 1;");
    } finally {
      globalThis.fetch = original;
      restore();
    }

    expect(seen).toEqual(["init"]);
  });

  /**
   * Answers each import action from `script`, and records the bodies sent.
   * An upload to `https://upload.example/` answers the md5 it was sent.
   */
  const scripted = (
    script: (body: any, calls: any[]) => Record<string, unknown>,
  ) => {
    const calls: any[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      const target = String(url);
      if (target.startsWith("https://upload.example/")) {
        const bytes = init.body as Uint8Array;
        const { md5 } = await import("@noble/hashes/legacy.js");
        const hex = Array.from(md5(bytes))
          .map((it) => it.toString(16).padStart(2, "0"))
          .join("");
        return new Response(null, {
          status: 200,
          headers: { etag: `"${hex}"` },
        });
      }
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      calls.push(body);
      // `__messages` is the envelope's own, beside `result`.
      const { __messages, ...result } = script(body, calls);
      return new Response(
        JSON.stringify({ success: true, result, messages: __messages ?? [] }),
      );
    }) as typeof globalThis.fetch;
    const api = new CloudflareProvisionClient({
      apiToken: "test-token",
      accountId: "acct-1",
    });
    return { api, calls, restore: () => (globalThis.fetch = original) };
  };

  it("polls an init that answers active without an upload URL, and never ingests without a filename", async ({
    expect,
  }) => {
    // #Q4803: D1 already holds a file of that md5, and its import is still
    // running. The `ingest` that followed was sent with `filename: undefined`
    // and refused as "Invalid property: filename => Required".
    const { api, calls, restore } = scripted((body) =>
      body.action === "init"
        ? { status: "active", at_bookmark: "b0" }
        : { status: "complete" },
    );
    try {
      await api.d1Import("db-uuid-1", "SELECT 1;");
    } finally {
      restore();
    }
    expect(calls.map((it) => it.action)).toEqual(["init", "poll"]);
    expect(calls[1].current_bookmark).toBe("b0");
  });

  it("runs the file again under a new md5 when init answers a stored import in error", async ({
    expect,
  }) => {
    // #Q4804: D1 keeps a failed import under its md5, so a retry of the same
    // SQL found it again: it could never re-run the file.
    let uploaded = "";
    const { api, calls, restore } = scripted((body, seen) => {
      if (body.action === "init") {
        return body.etag === seen[0].etag
          ? { status: "error", error: "too many terms in compound SELECT" }
          : { upload_url: "https://upload.example/x", filename: "f2" };
      }
      return body.action === "ingest"
        ? { status: "active", at_bookmark: "b1" }
        : { status: "complete", success: true };
    });
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (String(url).startsWith("https://upload.example/")) {
        uploaded = new TextDecoder().decode(init.body as Uint8Array);
      }
      return original(url, init);
    }) as typeof globalThis.fetch;
    try {
      await api.d1Import("db-uuid-1", "SELECT 1;");
    } finally {
      globalThis.fetch = original;
      restore();
    }
    expect(calls.map((it) => it.action)).toEqual([
      "init",
      "init",
      "ingest",
      "poll",
    ]);
    expect(calls[1].etag).not.toBe(calls[0].etag);
    expect(calls[2].filename).toBe("f2");
    expect(uploaded).toMatch(/^SELECT 1;\n-- alepha-import retry 1\n$/);
  });

  it("reports D1's reason when the run again fails too, and never ingests without a filename", async ({
    expect,
  }) => {
    const { api, calls, restore } = scripted((body, seen) =>
      body.action === "init" && body.etag === seen[0].etag
        ? { status: "error", error: "too many terms in compound SELECT" }
        : body.action === "init"
          ? { upload_url: "https://upload.example/x", filename: "f2" }
          : { status: "error", error: "too many terms in compound SELECT" },
    );
    try {
      await expect(api.d1Import("db-uuid-1", "SELECT 1;")).rejects.toThrow(
        "D1 could not apply the migration: too many terms in compound SELECT (an earlier attempt failed with: too many terms in compound SELECT).",
      );
    } finally {
      restore();
    }
    expect(calls.filter((it) => it.action === "ingest")).toEqual([
      expect.objectContaining({ filename: "f2" }),
    ]);
  });

  it("does not take a stored complete with success false as applied", async ({
    expect,
  }) => {
    const { api, calls, restore } = scripted((body, seen) =>
      body.action === "init" && body.etag === seen[0].etag
        ? { status: "complete", success: false, error: "constraint failed" }
        : body.action === "init"
          ? { upload_url: "https://upload.example/x", filename: "f2" }
          : { status: "complete", success: true },
    );
    try {
      await api.d1Import("db-uuid-1", "SELECT 1;");
    } finally {
      restore();
    }
    expect(calls.map((it) => it.action)).toEqual(["init", "init", "ingest"]);
  });

  it("refuses a poll that answers complete with success false", async ({
    expect,
  }) => {
    const { api, restore } = scripted((body) =>
      body.action === "init"
        ? { upload_url: "https://upload.example/x", filename: "f" }
        : body.action === "ingest"
          ? { status: "active", at_bookmark: "b1" }
          : {
              status: "complete",
              success: false,
              result: { error: "UNIQUE constraint failed: quest.id" },
            },
    );
    try {
      await expect(api.d1Import("db-uuid-1", "SELECT 1;")).rejects.toThrow(
        "D1 could not apply the migration: UNIQUE constraint failed: quest.id.",
      );
    } finally {
      restore();
    }
  });

  it("builds the reason from {message} notes", async ({ expect }) => {
    const { api, restore } = scripted((body) =>
      body.action === "init"
        ? { upload_url: "https://upload.example/x", filename: "f" }
        : {
            status: "error",
            errors: [{ message: 'near "SELEC": syntax error' }, "statement 2"],
            __messages: ["Processed 1 query."],
          },
    );
    try {
      await expect(api.d1Import("db-uuid-1", "SELECT 1;")).rejects.toThrow(
        'D1 could not apply the migration: near "SELEC": syntax error; statement 2.',
      );
    } finally {
      restore();
    }
  });

  it("falls back to the envelope's messages when nothing else gives a reason", async ({
    expect,
  }) => {
    const { api, restore } = scripted((body) =>
      body.action === "init"
        ? { upload_url: "https://upload.example/x", filename: "f" }
        : {
            status: "error",
            __messages: [{ message: "statement 2 of 4" }, "rolled back"],
          },
    );
    try {
      await expect(api.d1Import("db-uuid-1", "SELECT 1;")).rejects.toThrow(
        "D1 could not apply the migration: statement 2 of 4; rolled back.",
      );
    } finally {
      restore();
    }
  });

  it("refuses a complete whose result says success false", async ({
    expect,
  }) => {
    // Wrangler's types put the flag inside `result` on a `complete` answer.
    const { api, restore } = scripted((body) =>
      body.action === "init"
        ? { upload_url: "https://upload.example/x", filename: "f" }
        : { status: "complete", result: { success: false, error: "boom" } },
    );
    try {
      await expect(api.d1Import("db-uuid-1", "SELECT 1;")).rejects.toThrow(
        "D1 could not apply the migration: boom.",
      );
    } finally {
      restore();
    }
  });

  it("retries a stored failure answered as success false with no status", async ({
    expect,
  }) => {
    const { api, calls, restore } = scripted((body, seen) =>
      body.action === "init" && body.etag === seen[0].etag
        ? { success: false, error: "constraint failed" }
        : body.action === "init"
          ? { upload_url: "https://upload.example/x", filename: "f2" }
          : { status: "complete" },
    );
    try {
      await api.d1Import("db-uuid-1", "SELECT 1;");
    } finally {
      restore();
    }
    expect(calls.map((it) => it.action)).toEqual(["init", "init", "ingest"]);
  });

  it("walks the same retry chain on every deploy, so a variant that completed is never run twice", async ({
    expect,
  }) => {
    // Deploy 2 ran `retry 1` to completion but its bookkeeping row did not
    // land; deploy 3 must find that completion, not run a fresh variant.
    const run = async (stored: Map<string, Record<string, unknown>>) => {
      const { api, calls, restore } = scripted((body) => {
        if (body.action === "init") {
          return (
            stored.get(body.etag) ?? {
              upload_url: "https://upload.example/x",
              filename: body.etag,
            }
          );
        }
        if (body.action === "ingest") {
          stored.set(body.filename, { status: "complete" });
        }
        return { status: "complete" };
      });
      try {
        await api.d1Import("db-uuid-1", "SELECT 1;");
      } finally {
        restore();
      }
      return calls;
    };

    const stored = new Map<string, Record<string, unknown>>();
    const first = await run(stored);
    const original = first[0].etag;
    // Pretend the first run failed: its md5 is a stored error now.
    stored.clear();
    stored.set(original, { status: "error", error: "boom" });

    const second = await run(stored);
    expect(second.map((it) => it.action)).toEqual(["init", "init", "ingest"]);
    const third = await run(stored);
    expect(third.map((it) => it.action)).toEqual(["init", "init"]);
    expect(third[1].etag).toBe(second[1].etag);
  });

  it("sends a whole multi-statement bookkeeping query as one sql string", async ({
    expect,
  }) => {
    const migration = [
      "PRAGMA foreign_keys=OFF;",
      "--> statement-breakpoint",
      "CREATE TABLE `__new_parent` (`id` integer PRIMARY KEY);",
      "--> statement-breakpoint",
      "INSERT INTO `__new_parent` SELECT * FROM `parent`;",
      "--> statement-breakpoint",
      "DROP TABLE `parent`;",
      "--> statement-breakpoint",
      "ALTER TABLE `__new_parent` RENAME TO `parent`;",
      "--> statement-breakpoint",
      "PRAGMA foreign_keys=ON;",
    ].join("\n");

    const { api, calls, restore } = capture();
    try {
      await api.d1Query("db-uuid-1", migration);
    } finally {
      restore();
    }

    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ sql: migration });
    // Nothing wrapped around it, in either direction.
    expect(/\bBEGIN\b/i.test(calls[0].body.sql)).toBe(false);
    expect(/\bCOMMIT\b/i.test(calls[0].body.sql)).toBe(false);
  });

  it("reads the applied names out of the API's own JSON", async ({
    expect,
  }) => {
    // The shell path scraped `--json` output with /"name":\s*"([^"]+)"/g,
    // which would have matched a `name` column of any other table that
    // happened to share the output.
    const { api, calls, restore } = capture([
      { success: true, results: [{ name: "0001_init.sql" }] },
    ]);
    let answer: Array<{ results?: Array<Record<string, any>> }>;
    try {
      answer = await api.d1Query(
        "db-uuid-1",
        "SELECT name FROM d1_migrations;",
      );
    } finally {
      restore();
    }

    expect(calls).toHaveLength(1);
    expect(answer[0]?.results?.[0]?.name).toBe("0001_init.sql");
  });

  it("names the database it could not find, and the ones it could", async ({
    expect,
  }) => {
    const { api, restore } = capture([
      { uuid: "u1", name: "my-app-staging" },
      { uuid: "u2", name: "my-app-production" },
    ]);
    try {
      await expect(api.resolveD1Id("my-app-preview")).rejects.toThrow(
        /No D1 database named 'my-app-preview'.*my-app-production, my-app-staging/s,
      );
      await expect(api.resolveD1Id("my-app-production")).resolves.toBe("u2");
    } finally {
      restore();
    }
  });

  it("stops polling after the wall-clock ceiling and names the migration, last status and messages (#Q5642)", async ({
    expect,
  }) => {
    let clock = 1_000_000;
    const { api, calls, restore } = scripted((body) => {
      if (body.action === "init") {
        return { upload_url: "https://upload.example/x", filename: "f" };
      }
      if (body.action === "ingest") {
        return { status: "active", at_bookmark: "b1", messages: ["Queued"] };
      }
      // Each poll is held open by D1 for 2 minutes.
      clock += 120_000;
      return {
        status: "active",
        at_bookmark: "b2",
        messages: ["Still importing table rebuild"],
      };
    });

    try {
      await expect(
        api.d1Import("db-uuid-1", "PRAGMA foreign_keys=OFF;", {
          name: "20261215_table_rebuild",
          maxPollMs: 300_000,
          now: () => clock,
        }),
      ).rejects.toThrow(
        "D1 did not finish applying '20261215_table_rebuild' within 360s (3 poll(s); last status 'active': Still importing table rebuild).",
      );
    } finally {
      restore();
    }

    expect(calls.map((it) => it.action)).toEqual([
      "init",
      "ingest",
      "poll",
      "poll",
      "poll",
    ]);
  });
});
