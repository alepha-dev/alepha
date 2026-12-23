import { describe, it } from "vitest";

import { CloudflareProvisionClient } from "../services/CloudflareProvisionClient.ts";

/**
 * A provisioning call the network failed (#Q6217): tried again when nothing
 * was sent, or when it only reads, and never otherwise.
 */
class QuickClient extends CloudflareProvisionClient {
  public readonly waits: number[] = [];

  protected override async backoff(attempt: number): Promise<void> {
    this.waits.push(attempt);
  }
}

/**
 * The shapes `fetch` rejects with: Bun carries the code on the error itself,
 * Node on its cause.
 */
const shapes = {
  "on the error": (code: string, message: string) =>
    Object.assign(new TypeError(message), { code }),
  "in its cause": (code: string, message: string) =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error(message), { code }),
    }),
};

const ok = (result: unknown) => () =>
  new Response(JSON.stringify({ success: true, result, errors: [] }));

describe("CloudflareProvisionClient retries", () => {
  /**
   * Answers each request with the next of `steps`, the last one for good. An
   * `Error` is thrown, as `fetch` does when no response came.
   */
  const serve = (steps: Array<Error | (() => Response)>) => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? "GET"} ${new URL(String(url)).pathname}`);
      const step = steps[Math.min(calls.length, steps.length) - 1]!;
      if (step instanceof Error) throw step;
      return step();
    }) as typeof globalThis.fetch;
    const api = new QuickClient({ apiToken: "token", accountId: "acct-1" });
    return { api, calls, restore: () => (globalThis.fetch = original) };
  };

  for (const [where, fail] of Object.entries(shapes)) {
    describe(`with the code ${where}`, () => {
      for (const code of ["EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED"]) {
        it(`tries a create again after ${code}, and goes on`, async ({
          expect,
        }) => {
          const { api, calls, restore } = serve([
            ok([]),
            fail(code, `getaddrinfo ${code} api.cloudflare.com`),
            fail(code, `getaddrinfo ${code} api.cloudflare.com`),
            ok({ uuid: "db-1", name: "acme" }),
          ]);
          try {
            expect(await api.ensureD1("acme")).toMatchObject({ uuid: "db-1" });
          } finally {
            restore();
          }
          expect(calls.filter((it) => it.startsWith("POST"))).toHaveLength(3);
          expect(api.waits).toEqual([1, 2]);
        });
      }

      for (const code of ["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"]) {
        it(`never sends a write again after ${code}`, async ({ expect }) => {
          const lost = fail(code, "the connection was lost");
          const { api, calls, restore } = serve([ok([]), lost]);
          try {
            await expect(api.ensureD1("acme")).rejects.toBe(lost);
          } finally {
            restore();
          }
          expect(calls.filter((it) => it.startsWith("POST"))).toHaveLength(1);
          expect(api.waits).toEqual([]);
        });

        it(`tries a read again after ${code}`, async ({ expect }) => {
          const { api, calls, restore } = serve([
            fail(code, "the connection was lost"),
            ok([{ uuid: "db-1", name: "acme" }]),
          ]);
          try {
            expect(await api.listD1()).toHaveLength(1);
          } finally {
            restore();
          }
          expect(calls).toHaveLength(2);
        });
      }

      it("says Cloudflare could not be reached, and how many times it tried", async ({
        expect,
      }) => {
        const failure = fail(
          "EAI_AGAIN",
          "getaddrinfo EAI_AGAIN api.cloudflare.com",
        );
        const { api, calls, restore } = serve([failure]);
        try {
          await expect(api.listD1()).rejects.toMatchObject({
            message:
              "Cloudflare could not be reached after 4 attempts (GET /accounts/acct-1/d1/database): getaddrinfo EAI_AGAIN api.cloudflare.com",
            cause: failure,
          });
        } finally {
          restore();
        }
        expect(calls).toHaveLength(4);
      });
    });
  }

  it("names the code of an error that has no message", async ({ expect }) => {
    const { api, restore } = serve([
      new TypeError("fetch failed", {
        cause: Object.assign(new AggregateError([]), { code: "ECONNREFUSED" }),
      }),
    ]);
    try {
      await expect(api.listD1()).rejects.toThrow(/database\): ECONNREFUSED$/);
    } finally {
      restore();
    }
  });

  it("takes an HTTP answer as one, whatever its status", async ({ expect }) => {
    const { api, calls, restore } = serve([
      () =>
        new Response(
          JSON.stringify({ success: false, errors: [{ message: "busy" }] }),
          { status: 503 },
        ),
    ]);
    try {
      await expect(api.listD1()).rejects.toThrow("busy");
    } finally {
      restore();
    }
    expect(calls).toHaveLength(1);
  });

  it("does not try again what no network error stopped", async ({ expect }) => {
    const { api, calls, restore } = serve([new TypeError("Invalid header")]);
    try {
      await expect(api.listD1()).rejects.toThrow("Invalid header");
    } finally {
      restore();
    }
    expect(calls).toHaveLength(1);
  });

  it("uploads a migration again when the upload never connected", async ({
    expect,
  }) => {
    const sql = "SELECT 1;\n";
    let etag = "";
    const { api, calls, restore } = serve([
      ok({ upload_url: "https://upload.example/signed", filename: "f.sql" }),
      shapes["in its cause"]("EAI_AGAIN", "getaddrinfo EAI_AGAIN"),
      () => new Response(null, { headers: { etag } }),
      ok({ success: true, status: "complete" }),
    ]);
    const served = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (typeof init.body === "string") {
        etag = JSON.parse(init.body).etag ?? etag;
      }
      return await served(url, init);
    }) as typeof globalThis.fetch;
    try {
      await api.d1Import("db-1", sql);
    } finally {
      restore();
    }
    expect(calls.filter((it) => it === "PUT /signed")).toHaveLength(2);
  });
});
