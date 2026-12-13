/**
 * An S3 endpoint small enough to read: path-style PUT, GET, HEAD, DELETE,
 * ListObjectsV2 with continuation, and multipart uploads, in memory. It
 * checks no signature, but records the access key of every request, so a
 * spec can tell which credentials wrote what.
 */
export interface FakeObject {
  body: Uint8Array<ArrayBuffer>;
  type?: string;
  meta: Record<string, string>;
}

export interface FakeS3 {
  url: string;
  bucket: string;
  objects: Map<string, FakeObject>;
  /** `METHOD key accessKey`, in order. */
  requests: string[];
  /** Requests answered with a 500 while it is set. */
  failing: boolean;
  multipartCompleted: number;
  stop: () => Promise<void>;
}

const xml = (body: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, {
    status,
    headers: { "content-type": "application/xml" },
  });

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const startFakeS3 = (bucket = "bay-test"): FakeS3 => {
  const objects = new Map<string, FakeObject>();
  const uploads = new Map<
    string,
    {
      key: string;
      type?: string;
      meta: Record<string, string>;
      parts: Map<number, Uint8Array<ArrayBuffer>>;
    }
  >();
  const fake: FakeS3 = {
    url: "",
    bucket,
    objects,
    requests: [],
    failing: false,
    multipartCompleted: 0,
    stop: async () => {},
  };
  let ids = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const url = new URL(req.url);
      const path = decodeURIComponent(url.pathname).replace(/^\//, "");
      const [b, ...rest] = path.split("/");
      const key = rest.join("/");
      const auth = req.headers.get("authorization") ?? "";
      const access =
        /Credential=([^/]+)\//.exec(auth)?.[1] ??
        url.searchParams.get("X-Amz-Credential")?.split("/")[0] ??
        "";
      fake.requests.push(`${req.method} ${key} ${access}`);
      if (fake.failing)
        return xml("<Error><Code>InternalError</Code></Error>", 500);
      if (b !== bucket)
        return xml("<Error><Code>NoSuchBucket</Code></Error>", 404);
      const q = url.searchParams;
      if (req.method === "GET" && !key && q.get("list-type") === "2") {
        const prefix = q.get("prefix") ?? "";
        const max = Number(q.get("max-keys") ?? 1000);
        const after = q.get("continuation-token") ?? "";
        const keys = [...objects.keys()]
          .filter((k) => k.startsWith(prefix) && k > after)
          .sort();
        const page = keys.slice(0, max);
        const truncated = keys.length > max;
        return xml(
          `<ListBucketResult><Name>${bucket}</Name><Prefix>${esc(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${esc(page.at(-1)!)}</NextContinuationToken>` : ""}${page
            .map(
              (k) =>
                `<Contents><Key>${esc(k)}</Key><Size>${objects.get(k)!.body.length}</Size><LastModified>2026-12-13T00:00:00.000Z</LastModified><ETag>"x"</ETag><StorageClass>STANDARD</StorageClass></Contents>`,
            )
            .join("")}</ListBucketResult>`,
        );
      }
      const meta = () =>
        Object.fromEntries(
          [...req.headers.entries()].filter(([h]) =>
            h.startsWith("x-amz-meta-"),
          ),
        );
      if (req.method === "POST" && q.has("uploads")) {
        const id = `u${++ids}`;
        uploads.set(id, {
          key,
          type: req.headers.get("content-type") ?? undefined,
          meta: meta(),
          parts: new Map(),
        });
        return xml(
          `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${esc(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
        );
      }
      if (req.method === "PUT" && q.has("uploadId")) {
        const up = uploads.get(q.get("uploadId")!);
        if (!up) return xml("<Error><Code>NoSuchUpload</Code></Error>", 404);
        up.parts.set(
          Number(q.get("partNumber")),
          new Uint8Array(await req.arrayBuffer()),
        );
        return new Response(null, {
          headers: { etag: `"p${q.get("partNumber")}"` },
        });
      }
      if (req.method === "POST" && q.has("uploadId")) {
        const up = uploads.get(q.get("uploadId")!);
        if (!up) return xml("<Error><Code>NoSuchUpload</Code></Error>", 404);
        await req.text();
        const parts = [...up.parts.entries()].sort(([a], [b]) => a - b);
        const size = parts.reduce((n, [, p]) => n + p.length, 0);
        const body = new Uint8Array(size);
        let at = 0;
        for (const [, p] of parts) {
          body.set(p, at);
          at += p.length;
        }
        objects.set(up.key, { body, type: up.type, meta: up.meta });
        uploads.delete(q.get("uploadId")!);
        fake.multipartCompleted++;
        return xml(
          `<CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${esc(up.key)}</Key><ETag>"m"</ETag></CompleteMultipartUploadResult>`,
        );
      }
      if (req.method === "DELETE" && q.has("uploadId")) {
        uploads.delete(q.get("uploadId")!);
        return new Response(null, { status: 204 });
      }
      if (req.method === "PUT") {
        objects.set(key, {
          body: new Uint8Array(await req.arrayBuffer()),
          type: req.headers.get("content-type") ?? undefined,
          meta: meta(),
        });
        return new Response(null, { headers: { etag: '"e"' } });
      }
      if (req.method === "GET" || req.method === "HEAD") {
        const o = objects.get(key);
        if (!o)
          return req.method === "HEAD"
            ? new Response(null, { status: 404 })
            : xml(
                `<Error><Code>NoSuchKey</Code><Key>${esc(key)}</Key></Error>`,
                404,
              );
        return new Response(req.method === "HEAD" ? null : o.body, {
          headers: {
            "content-length": String(o.body.length),
            "content-type": o.type ?? "application/octet-stream",
            ...o.meta,
          },
        });
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      return xml("<Error><Code>NotImplemented</Code></Error>", 501);
    },
  });
  fake.url = `http://127.0.0.1:${server.port}`;
  fake.stop = () => server.stop(true);
  return fake;
};
