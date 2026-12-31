import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  brotliCompressSync,
  gunzipSync,
  gzipSync,
  zstdCompressSync,
  zstdDecompressSync,
} from "node:zlib";

import { Alepha } from "alepha";
import { ServerProvider } from "alepha/server";

import { $proxy } from "../index.ts";

/**
 * Bun's `fetch` decodes a body with one content coding, and none when there
 * are several (#Q6731). `node:http` reads the answer, since `fetch` would
 * hide what was sent.
 */
describe("$proxy content codings (bun)", () => {
  let upstream: Server;
  let alepha: Alepha;
  let base: URL;

  const big = "a".repeat(5000);
  const encoders: Record<string, (input: Uint8Array) => Buffer> = {
    gzip: (input) => gzipSync(input),
    br: (input) => brotliCompressSync(input),
    zstd: (input) => zstdCompressSync(input),
    identity: (input) => Buffer.from(input),
  };

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      const codings = req.url!.slice(1).split("-");
      const body = codings.reduce<Buffer>(
        (bytes, coding) => encoders[coding](bytes),
        Buffer.from(big),
      );
      res.writeHead(200, {
        "content-type": "text/plain",
        "content-encoding": codings.join(", "),
        "content-length": body.length,
      });
      res.end(body);
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    const { port } = upstream.address() as AddressInfo;

    class App {
      up = $proxy({
        path: "/up/*",
        target: `http://127.0.0.1:${port}`,
        rewrite: (url) => {
          url.pathname = url.pathname.replace(/^\/up/, "");
        },
      });
    }
    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(App);
    await alepha.start();
    base = new URL(alepha.inject(ServerProvider).hostname);
  });

  afterAll(async () => {
    await alepha.stop();
    upstream.close();
  });

  const get = (path: string) =>
    new Promise<{ encoding?: string; length?: string; body: Buffer }>(
      (resolve, reject) => {
        httpRequest(new URL(path, base), (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              encoding: res.headers["content-encoding"],
              length: res.headers["content-length"],
              body: Buffer.concat(chunks),
            }),
          );
          res.on("error", reject);
        })
          .on("error", reject)
          .end();
      },
    );

  it("passes a body compressed twice through, with its content-encoding", async () => {
    const both = await get("/up/gzip-zstd");
    expect(both.encoding).toBe("gzip, zstd");
    expect(gunzipSync(zstdDecompressSync(both.body)).toString()).toBe(big);

    const twice = await get("/up/gzip-gzip");
    expect(twice.encoding).toBe("gzip, gzip");
    expect(gunzipSync(gunzipSync(twice.body)).toString()).toBe(big);
  });

  it("answers the decoded body of a single coding, without its encoding headers", async () => {
    for (const path of ["gzip", "br", "zstd", "gzip-identity"]) {
      const answer = await get(`/up/${path}`);
      expect(answer.encoding).toBeUndefined();
      expect(answer.body.toString()).toBe(big);
    }
  });
});
