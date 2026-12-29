import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { WorkerCloudflareAdapter } from "../adapters/WorkerCloudflareAdapter.ts";
import { AlephaInfraLibPlugin } from "../index.ts";
import { CloudflareProvisionClient } from "../services/CloudflareProvisionClient.ts";

/**
 * Deleting what is already gone (#Q6484).
 *
 * A teardown keeps in the record whatever a delete failed on. A resource
 * somebody removed by hand answers 404 on every retry, so a delete that threw
 * on it left a record nothing could ever empty.
 */
describe("CloudflareProvisionClient deletes of a missing resource", () => {
  /**
   * Cloudflare answering `status` to every request, except the paths in
   * `standing`, which it deletes.
   */
  const cloudflare = (
    status: number,
    standing: string[] = [],
    code = 10007,
  ) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      const path = new URL(String(url)).pathname.replace(
        /^.*\/accounts\/acct-1/,
        "",
      );
      return standing.includes(path)
        ? new Response(
            JSON.stringify({ success: true, result: null, errors: [] }),
          )
        : new Response(
            JSON.stringify({
              success: false,
              result: null,
              errors: [{ code, message: "refused" }],
            }),
            { status },
          );
    }) as typeof globalThis.fetch;
    return { restore: () => (globalThis.fetch = original) };
  };

  const credential = { apiToken: "test-token", accountId: "acct-1" };

  const deletes: Array<
    [string, (api: CloudflareProvisionClient) => Promise<void>]
  > = [
    ["deleteWorker", (api) => api.deleteWorker("w")],
    [
      "deleteQueue",
      (api) => api.deleteQueue("q", [{ queue_id: "q-1", queue_name: "q" }]),
    ],
    ["deleteKV", (api) => api.deleteKV("kv-1")],
    ["deleteHyperdrive", (api) => api.deleteHyperdrive("hd-1")],
    ["deleteR2", (api) => api.deleteR2("bucket")],
    ["deleteD1", (api) => api.deleteD1("db-1")],
  ];

  for (const [name, act] of deletes) {
    it(`${name} is quiet on a 404 and throws on any other refusal`, async ({
      expect,
    }) => {
      const gone = cloudflare(404);
      try {
        await act(new CloudflareProvisionClient(credential));
      } finally {
        gone.restore();
      }

      // ⚠️ A 404 with code 7003 is a path Cloudflare could not route, as for a
      // wrong account id: the resource may well be standing.
      for (const [status, code] of [
        [403, 10000],
        [404, 7003],
      ] as const) {
        const refused = cloudflare(status, [], code);
        try {
          await expect(
            act(new CloudflareProvisionClient(credential)),
          ).rejects.toThrow(/refused/);
        } finally {
          refused.restore();
        }
      }
    });
  }

  const adapter = () =>
    Alepha.create()
      .with(AlephaInfraLibPlugin)
      .inject(WorkerCloudflareAdapter)
      .use(credential);

  const record = {
    worker: "w",
    durableObjects: true,
    kv: { name: "k", id: "kv-1" },
    hyperdrive: { name: "h", id: "hd-1" },
  };

  it("lets a teardown strike a Worker removed by hand", async ({ expect }) => {
    const { restore } = cloudflare(404, ["/storage/kv/namespaces/kv-1"]);
    try {
      expect(await adapter().teardownRecorded(record)).toEqual({
        removed: ["worker", "durableObjects", "kv", "hyperdrive"],
        kept: [],
        failed: [],
      });
    } finally {
      restore();
    }
  });

  it("keeps in `failed` a delete refused for another reason", async ({
    expect,
  }) => {
    const { restore } = cloudflare(403, ["/storage/kv/namespaces/kv-1"]);
    try {
      const result = await adapter().teardownRecorded(record);
      expect(result.removed).toEqual(["kv"]);
      expect(result.failed.map((it) => it.resource)).toEqual([
        "worker",
        "hyperdrive",
      ]);
    } finally {
      restore();
    }
  });
});
