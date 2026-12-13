import { gzipSync } from "node:zlib";
import * as zlib from "node:zlib";

/** One entry of a test archive: a file (data), a directory, or any raw type. */
export interface TarEntry {
  name: string;
  data?: string | Buffer;
  type?: string;
  mode?: number;
}

const octal = (value: number, length: number): string =>
  value.toString(8).padStart(length - 1, "0") + "\0";

const header = (
  name: string,
  size: number,
  type: string,
  mode: number,
): Buffer => {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write(octal(mode, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(0, 12), 136);
  block.write("        ", 148);
  block.write(type, 156);
  block.write("ustar\0", 257);
  block.write("00", 263);
  let sum = 0;
  for (const b of block) sum += b;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
};

const pad = (n: number) => Buffer.alloc((512 - (n % 512)) % 512);

/** A ustar archive; a name over 100 bytes goes in a pax header, as `alepha pack` writes it. */
export const tarball = (entries: TarEntry[]): Buffer => {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? "");
    const type = entry.type ?? (entry.name.endsWith("/") ? "5" : "0");
    if (Buffer.byteLength(entry.name) > 100) {
      const record = ` path=${entry.name}\n`;
      const bytes = Buffer.byteLength(record);
      let length = bytes + 1;
      while (String(length).length + bytes !== length)
        length = String(length).length + bytes;
      const body = Buffer.from(`${length}${record}`);
      parts.push(
        header("PaxHeader", body.length, "x", 0o644),
        body,
        pad(body.length),
      );
    }
    parts.push(
      header(entry.name, data.length, type, entry.mode ?? 0o644),
      data,
      pad(data.length),
    );
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
};

export const gzipTar = (entries: TarEntry[]): Buffer =>
  gzipSync(tarball(entries));

export const zstdTar = (entries: TarEntry[]): Buffer =>
  (
    zlib as unknown as { zstdCompressSync: (b: Buffer) => Buffer }
  ).zstdCompressSync(tarball(entries));

/** The artifact `alepha pack` writes for a server app: a manifest, an entry, a public folder. */
export const serverArtifact = (options: {
  project?: string;
  runtime?: string;
  runtimeVersion?: string;
  entry?: string;
  script?: string;
  database?: boolean;
  bucket?: boolean;
  extra?: TarEntry[];
}): Buffer =>
  zstdTar([
    {
      name: "manifest.json",
      data: JSON.stringify({
        project: options.project ?? "acme",
        runtimes: [
          {
            runtime: options.runtime ?? "node",
            ...(options.runtimeVersion !== ""
              ? { runtimeVersion: options.runtimeVersion ?? "22" }
              : {}),
            entry: options.entry ?? "server/index.js",
          },
        ],
        resources: {
          hasDatabase: Boolean(options.database),
          hasBucket: Boolean(options.bucket),
        },
      }),
    },
    { name: "server/", type: "5" },
    {
      name: options.entry ?? "server/index.js",
      data:
        options.script ??
        `require("node:http").createServer((q, s) => s.end("ok " + process.env.APP_NAME)).listen(Number(process.env.SERVER_PORT), process.env.SERVER_HOST);`,
    },
    { name: "public/", type: "5" },
    { name: "public/robots.txt", data: "User-agent: *\n" },
    ...(options.extra ?? []),
  ]);
