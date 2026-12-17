import {
  closeSync,
  createReadStream,
  mkdirSync,
  openSync,
  readSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import { createGunzip, createZstdDecompress } from "node:zlib";

import { AlephaError } from "alepha";

/**
 * Extract an `alepha pack` artifact (`.tar.zst`, or `.tar.gz` from before
 * the change) into `dest`, hardened: no absolute path and no `..`, only
 * regular files and directories (a symlink, a hard link or a device
 * refuses the artifact), the archive's mode bits ignored (files 0644,
 * directories 0755: no setuid survives), and each entry capped. The
 * compression is read from the stream's magic bytes, not the file name.
 */
export const MAX_ENTRY_BYTES = 512 * 1024 * 1024;
export const MAX_META_BYTES = 64 * 1024;

const BLOCK = 512;

const magicOf = (path: string): Buffer => {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(4);
    const n = readSync(fd, head, 0, 4, 0);
    return head.subarray(0, n);
  } finally {
    closeSync(fd);
  }
};

const decompressor = (head: Buffer) => {
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b)
    return createGunzip();
  if (
    head.length >= 4 &&
    head[0] === 0x28 &&
    head[1] === 0xb5 &&
    head[2] === 0x2f &&
    head[3] === 0xfd
  )
    return createZstdDecompress();
  throw new AlephaError(
    `artifact is neither a gzip nor a zstd archive (first bytes ${head.toString("hex")}); \`alepha pack\` produces .tar.zst`,
  );
};

const cstring = (block: Buffer, offset: number, length: number): string => {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? length : end).toString("utf8");
};

/** An octal size, or GNU's base-256 for a large one. */
const sizeOf = (block: Buffer): number => {
  const field = block.subarray(124, 136);
  if (field[0]! & 0x80) {
    // Bit 6 (0x40) marks a negative two's-complement GNU base-256 value.
    if (field[0]! & 0x40) {
      throw new AlephaError("archive entry has a negative size");
    }
    let n = field[0]! & 0x3f;
    for (let i = 1; i < field.length; i++) {
      n = n * 256 + field[i]!;
      if (!Number.isSafeInteger(n)) {
        throw new AlephaError(
          "archive entry size overflows safe integer range",
        );
      }
    }
    return n;
  }
  const text = cstring(block, 124, 12).trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) {
    throw new AlephaError(`archive entry has invalid size: ${text}`);
  }
  const n = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new AlephaError(`archive entry has invalid size: ${text}`);
  }
  return n;
};

/** `path=...` from a pax header. */
const paxPath = (body: Buffer): string | undefined => {
  let at = 0;
  let path: string | undefined;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number.parseInt(body.subarray(at, space).toString(), 10);
    if (
      !Number.isFinite(length) ||
      length <= space - at + 1 ||
      at + length > body.length
    )
      break;
    const record = body.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0 && record.slice(0, eq) === "path") path = record.slice(eq + 1);
    at += length;
  }
  return path;
};

const targetOf = (root: string, name: string): string => {
  const clean = normalize(name.replaceAll("\\", "/"));
  if (
    isAbsolute(name) ||
    clean === ".." ||
    clean.startsWith(`..${sep}`) ||
    clean.startsWith("../")
  ) {
    throw new AlephaError(`archive entry escapes destination: ${name}`);
  }
  const target = join(root, clean);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new AlephaError(`archive entry escapes destination: ${name}`);
  }
  return target;
};

export const untar = async (
  src: string,
  dest: string,
  maxEntry = MAX_ENTRY_BYTES,
  maxTotal?: number,
): Promise<void> => {
  // The compression first: an archive refused here opens no stream at all.
  const inflate = decompressor(magicOf(src));
  const source = createReadStream(src);
  // `pipe` forwards no error: a read failure must end the extraction.
  source.on("error", (error) => inflate.destroy(error));
  const stream = source.pipe(inflate);
  const root = normalize(dest);
  mkdirSync(root, { recursive: true, mode: 0o755 });

  let buffer: Buffer = Buffer.alloc(0);
  // The entry being read: its remaining bytes and where they go.
  let remaining = 0;
  let padding = 0;
  let totalExtracted = 0;
  let fd: number | undefined;
  let meta: Buffer[] | undefined;
  let longName: string | undefined;
  let metaKind: "pax" | "gnu" | undefined;
  let ended = false;

  const finishEntry = () => {
    if (fd !== undefined) {
      closeSync(fd);
      fd = undefined;
    }
    if (meta) {
      const body = Buffer.concat(meta);
      longName =
        metaKind === "pax"
          ? (paxPath(body) ?? longName)
          : body.toString("utf8").replace(/\0+$/, "");
      meta = undefined;
      metaKind = undefined;
    }
  };

  const header = (block: Buffer) => {
    if (block.every((b) => b === 0)) {
      ended = true;
      return;
    }
    const type = String.fromCharCode(block[156]!);
    const size = sizeOf(block);
    const prefix = cstring(block, 345, 155);
    const short = cstring(block, 0, 100);
    const name = longName ?? (prefix ? `${prefix}/${short}` : short);
    if (type === "x" || type === "L") {
      if (size > MAX_META_BYTES) {
        throw new AlephaError(
          `archive metadata entry is ${size} bytes, over the ${MAX_META_BYTES} limit`,
        );
      }
      meta = [];
      metaKind = type === "x" ? "pax" : "gnu";
    } else if (type === "g") {
      meta = undefined;
    } else {
      longName = undefined;
      const target = targetOf(root, name);
      if (type === "5") {
        mkdirSync(target, { recursive: true, mode: 0o755 });
      } else if (type === "0" || type === "\0") {
        if (size > maxEntry) {
          throw new AlephaError(
            `archive entry ${name} is ${size} bytes, over the ${maxEntry} limit`,
          );
        }
        totalExtracted += size;
        if (maxTotal !== undefined && totalExtracted > maxTotal) {
          throw new AlephaError(
            `archive unpacked size exceeds the ${maxTotal} byte limit`,
          );
        }
        mkdirSync(join(target, ".."), { recursive: true, mode: 0o755 });
        fd = openSync(target, "w", 0o644);
      } else {
        throw new AlephaError(
          `archive entry ${name} has unsupported type "${type}"; an app bundle must contain only regular files and directories`,
        );
      }
    }
    remaining = size;
    padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if (remaining === 0) finishEntry();
  };

  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      while (!ended) {
        if (remaining > 0) {
          if (!buffer.length) break;
          const take = Math.min(remaining, buffer.length);
          const part = buffer.subarray(0, take);
          if (fd !== undefined) writeSync(fd, part);
          else meta?.push(Buffer.from(part));
          buffer = buffer.subarray(take);
          remaining -= take;
          if (remaining === 0) finishEntry();
          continue;
        }
        if (padding > 0) {
          if (!buffer.length) break;
          const skip = Math.min(padding, buffer.length);
          buffer = buffer.subarray(skip);
          padding -= skip;
          continue;
        }
        if (buffer.length < BLOCK) break;
        const block = buffer.subarray(0, BLOCK);
        buffer = buffer.subarray(BLOCK);
        header(block);
      }
      if (ended) break;
    }
    if (remaining > 0)
      throw new AlephaError("read archive: unexpected end of the archive");
  } finally {
    if (fd !== undefined) closeSync(fd);
    source.destroy();
    stream.destroy();
  }
};
