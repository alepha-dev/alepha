import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, z } from "alepha";
import { $action, AlephaServer, ServerProvider } from "alepha/server";
import { FileSystemProvider, NodeFileSystemProvider } from "alepha/system";
import { afterAll, beforeAll, describe, it } from "vitest";

/**
 * Range requests on `z.file()` replies: a large download resumes where it was
 * cut, without the handler parsing `Range` itself.
 */
describe("file replies and Range", () => {
  // 4 KB of text: compressible, and above the compressor's threshold, so a
  // spec about compression has something it would compress.
  const content = Array.from({ length: 4096 }, (_, i) =>
    String.fromCharCode(97 + (i % 26)),
  ).join("");
  let dir = "";
  let path = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "alepha-ranges-"));
    path = join(dir, "album.txt");
    await writeFile(path, content);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const start = async () => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: NodeFileSystemProvider,
    });
    const fs = alepha.inject(FileSystemProvider);

    class App {
      // A file on disk, as `$storage` serves one on Node.
      disk = $action({
        method: "GET",
        path: "/disk",
        schema: { response: z.file() },
        handler: ({ reply }) => {
          reply.setHeader("etag", '"v1"');
          reply.setHeader("last-modified", "Tue, 15 Dec 2026 10:00:00 GMT");
          return fs.createFile({ path, name: "album.txt" });
        },
      });

      // Bytes in memory.
      memory = $action({
        method: "GET",
        path: "/memory",
        schema: { response: z.file() },
        handler: () =>
          fs.createFile({ text: "0123456789", name: "digits.txt" }),
      });

      // A one-shot stream cannot be sliced: always the whole file.
      stream = $action({
        method: "GET",
        path: "/stream",
        schema: { response: z.file() },
        handler: () =>
          fs.createFile({
            stream: new Response("0123456789").body!,
            name: "digits.txt",
            size: 10,
          }),
      });

      noRanges = $action({
        method: "GET",
        path: "/no-ranges",
        ranges: false,
        schema: { response: z.file() },
        handler: () =>
          fs.createFile({ text: "0123456789", name: "digits.txt" }),
      });
    }

    alepha.with(App).with(AlephaServer);
    await alepha.start();
    const hostname = alepha.inject(ServerProvider).hostname;
    return {
      alepha,
      get: (route: string, headers: Record<string, string> = {}) =>
        fetch(`${hostname}/api${route}`, { headers }),
      head: (route: string, headers: Record<string, string> = {}) =>
        fetch(`${hostname}/api${route}`, { method: "HEAD", headers }),
    };
  };

  it("sends the whole file with its length and accept-ranges", async ({
    expect,
  }) => {
    const { alepha, get } = await start();
    const res = await get("/disk", { "accept-encoding": "identity" });

    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("4096");
    expect(await res.text()).toBe(content);
    await alepha.stop();
  });

  it("answers bytes=a-b with 206 and only that part, from disk", async ({
    expect,
  }) => {
    const { alepha, get } = await start();
    const res = await get("/disk", { range: "bytes=100-199" });

    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 100-199/4096");
    expect(res.headers.get("content-length")).toBe("100");
    expect(await res.text()).toBe(content.slice(100, 200));
    await alepha.stop();
  });

  it("answers bytes=a- and bytes=-n", async ({ expect }) => {
    const { alepha, get } = await start();

    const open = await get("/memory", { range: "bytes=7-" });
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(await open.text()).toBe("789");

    const suffix = await get("/memory", { range: "bytes=-4" });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe("bytes 6-9/10");
    expect(await suffix.text()).toBe("6789");

    // An end past the file is clamped to its last byte.
    const clamped = await get("/memory", { range: "bytes=8-500" });
    expect(clamped.headers.get("content-range")).toBe("bytes 8-9/10");
    expect(await clamped.text()).toBe("89");
    await alepha.stop();
  });

  it("answers an unsatisfiable range with 416 and an empty body", async ({
    expect,
  }) => {
    const { alepha, get } = await start();
    const res = await get("/memory", { range: "bytes=10-20" });

    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe("bytes */10");
    expect(await res.text()).toBe("");
    await alepha.stop();
  });

  it("sends the whole file for several ranges or a malformed header", async ({
    expect,
  }) => {
    const { alepha, get } = await start();
    for (const range of [
      "bytes=0-1, 4-5",
      "bytes=5-2",
      "items=0-1",
      "bytes=-",
    ]) {
      const res = await get("/memory", { range });
      expect(res.status, range).toBe(200);
      expect(await res.text(), range).toBe("0123456789");
    }
    await alepha.stop();
  });

  it("honours If-Range only on a strong etag or the exact last-modified", async ({
    expect,
  }) => {
    const { alepha, get } = await start();
    const partial = (ifRange: string) =>
      get("/disk", {
        range: "bytes=0-9",
        "if-range": ifRange,
        "accept-encoding": "identity",
      }).then((res) => res.status);

    expect(await partial('"v1"')).toBe(206);
    expect(await partial("Tue, 15 Dec 2026 10:00:00 GMT")).toBe(206);
    // The file changed since the client's copy: the whole file, so the
    // client never glues two versions together.
    expect(await partial('"v2"')).toBe(200);
    expect(await partial("Wed, 16 Dec 2026 10:00:00 GMT")).toBe(200);
    // A weak tag never matches (strong comparison).
    expect(await partial('W/"v1"')).toBe(200);
    // A file reply with no validator of its own: the whole file.
    const memory = await get("/memory", {
      range: "bytes=0-1",
      "if-range": '"v1"',
    });
    expect(memory.status).toBe(200);
    await alepha.stop();
  });

  it("sends the whole file when the route opts out with ranges: false", async ({
    expect,
  }) => {
    const { alepha, get } = await start();
    const res = await get("/no-ranges", { range: "bytes=0-1" });

    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBeNull();
    expect(await res.text()).toBe("0123456789");
    await alepha.stop();
  });

  it("sends the whole file when the source cannot be sliced", async ({
    expect,
  }) => {
    const { alepha, get } = await start();
    const res = await get("/stream", { range: "bytes=0-1" });

    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBeNull();
    expect(await res.text()).toBe("0123456789");
    await alepha.stop();
  });

  it("never compresses a partial response", async ({ expect }) => {
    const { alepha, get } = await start();

    // The whole file is compressed as usual...
    const whole = await get("/disk", { "accept-encoding": "gzip" });
    expect(whole.headers.get("content-encoding")).toBe("gzip");
    // Offsets into gzip bytes are not offsets into the file: a compressed
    // reply offers no ranges.
    expect(whole.headers.get("accept-ranges")).toBeNull();
    await whole.arrayBuffer();

    // ...but a range is sent as the identity bytes it describes.
    const part = await get("/disk", {
      range: "bytes=1000-2999",
      "accept-encoding": "gzip",
    });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-encoding")).toBeNull();
    expect(part.headers.get("content-length")).toBe("2000");
    expect(await part.text()).toBe(content.slice(1000, 3000));
    await alepha.stop();
  });

  it("keeps accept-ranges and the length on HEAD", async ({ expect }) => {
    const { alepha, head } = await start();
    const res = await head("/disk", { "accept-encoding": "identity" });

    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("4096");
    await alepha.stop();
  });
});
