import { AlephaError } from "alepha";

/**
 * Minimal POSIX USTAR + PAX tar writer and strict reader for Bay host
 * backups (#Q5434).
 *
 * Unlike `bay/src/apps/untar.ts` (which unpacks compressed app archives with
 * world-readable 0644 modes), host backups are uncompressed `.tar` wrapped in
 * age encryption, must preserve long paths (Caddy cert paths, stack revisions),
 * reject symlinks / non-regular entries / path traversal, and let the caller
 * write every file with mode `0600` in `0700` directories.
 */

export interface HostTarEntry {
  path: string;
  data: Uint8Array;
}

const BLOCK = 512;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Validate a logical relative archive path: no absolute paths, traversal, NULs, or backslashes. */
export const assertSafeTarPath = (path: string): string => {
  if (!path || path.includes("\0") || path.includes("\\")) {
    throw new AlephaError(`unsafe archive path: "${path}"`);
  }
  const normalized = path.replace(/\/+$/, "");
  if (!normalized || normalized.startsWith("/")) {
    throw new AlephaError(`unsafe archive path: "${path}"`);
  }
  const parts = normalized.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new AlephaError(`unsafe archive path: "${path}"`);
  }
  return normalized;
};

const pad = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK;

const writeOctal = (
  buf: Uint8Array,
  offset: number,
  length: number,
  value: number,
): void => {
  const oct = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(length - 1, "0");
  const bytes = encoder.encode(oct.slice(-(length - 1)));
  buf.set(bytes, offset);
  buf[offset + length - 1] = 0;
};

const makeHeader = (
  name: string,
  size: number,
  typeflag: string,
  mode = 0o600,
  mtimeSeconds = 0,
): Uint8Array => {
  const header = new Uint8Array(BLOCK);
  const nameBytes = encoder.encode(name).slice(0, 100);
  header.set(nameBytes, 0);
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, mtimeSeconds);
  // Checksum placeholder: 8 ASCII spaces.
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);
  header.set(encoder.encode("ustar\0"), 257);
  header.set(encoder.encode("00"), 263);

  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += header[i]!;
  const chk = sum.toString(8).padStart(6, "0");
  header.set(encoder.encode(chk), 148);
  header[154] = 0;
  header[155] = 0x20;
  return header;
};

const makePaxRecord = (key: string, value: string): Uint8Array => {
  const tail = ` ${key}=${value}\n`;
  let len = encoder.encode(tail).length + 1;
  while (true) {
    const line = `${len}${tail}`;
    const bytes = encoder.encode(line);
    if (bytes.length === len) return bytes;
    len = bytes.length;
  }
};

const concat = (chunks: Uint8Array[]): Uint8Array => {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
};

/** Pack regular file entries into a POSIX USTAR/PAX tar archive. */
export const packHostTar = (entries: HostTarEntry[]): Uint8Array => {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    const safePath = assertSafeTarPath(entry.path);
    const nameBytes = encoder.encode(safePath);
    const needsPax =
      nameBytes.length > 100 ||
      entry.data.length > 0o77777777777 ||
      nameBytes.some((b) => b > 127);

    if (needsPax) {
      const paxParts: Uint8Array[] = [makePaxRecord("path", safePath)];
      if (entry.data.length > 0o77777777777) {
        paxParts.push(makePaxRecord("size", String(entry.data.length)));
      }
      const paxBody = concat(paxParts);
      const paxName = `PaxHeaders/${safePath}`.slice(0, 99);
      chunks.push(makeHeader(paxName, paxBody.length, "x", 0o600));
      chunks.push(paxBody);
      const paxPad = pad(paxBody.length);
      if (paxPad) chunks.push(new Uint8Array(paxPad));
    }

    chunks.push(makeHeader(safePath, entry.data.length, "0", 0o600));
    chunks.push(entry.data);
    const dataPad = pad(entry.data.length);
    if (dataPad) chunks.push(new Uint8Array(dataPad));
  }
  // End-of-archive: two 512-byte zero blocks.
  chunks.push(new Uint8Array(BLOCK * 2));
  return concat(chunks);
};

const isZeroBlock = (bytes: Uint8Array, offset: number): boolean => {
  for (let i = 0; i < BLOCK; i++) {
    if (bytes[offset + i] !== 0) return false;
  }
  return true;
};

const readString = (
  bytes: Uint8Array,
  offset: number,
  length: number,
): string => {
  let end = offset;
  const max = offset + length;
  while (end < max && bytes[end] !== 0) end++;
  return decoder.decode(bytes.subarray(offset, end));
};

const readOctal = (
  bytes: Uint8Array,
  offset: number,
  length: number,
): number => {
  const raw = readString(bytes, offset, length).trim();
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 8);
  if (Number.isNaN(parsed) || parsed < 0) {
    throw new AlephaError(`malformed tar octal field: "${raw}"`);
  }
  return parsed;
};

const verifyChecksum = (header: Uint8Array): void => {
  const expected = readOctal(header, 148, 8);
  let unsigned = 0;
  for (let i = 0; i < BLOCK; i++) {
    unsigned += i >= 148 && i < 156 ? 0x20 : header[i]!;
  }
  if (unsigned !== expected) {
    throw new AlephaError("corrupt tar archive: header checksum mismatch");
  }
};

const parsePax = (data: Uint8Array): Record<string, string> => {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space < 0) break;
    const len = Number.parseInt(decoder.decode(data.subarray(pos, space)), 10);
    if (!Number.isFinite(len) || len <= 0 || pos + len > data.length) {
      throw new AlephaError("malformed PAX extended header");
    }
    const record = decoder.decode(data.subarray(space + 1, pos + len - 1));
    const eq = record.indexOf("=");
    if (eq > 0) {
      out[record.slice(0, eq)] = record.slice(eq + 1);
    }
    pos += len;
  }
  return out;
};

/**
 * Parse a host backup tar archive, rejecting path traversal, symlinks, hard
 * links, devices, FIFOs, and corrupt headers. Returns only regular files.
 */
export const extractHostTar = (bytes: Uint8Array): HostTarEntry[] => {
  if (bytes.length < BLOCK || bytes.length % BLOCK !== 0) {
    throw new AlephaError("corrupt tar archive: unexpected byte length");
  }
  const entries: HostTarEntry[] = [];
  let offset = 0;
  let pax: Record<string, string> = {};

  while (offset + BLOCK <= bytes.length) {
    if (isZeroBlock(bytes, offset)) {
      break;
    }
    const header = bytes.subarray(offset, offset + BLOCK);
    verifyChecksum(header);
    offset += BLOCK;

    const rawName = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const ustarName = prefix ? `${prefix}/${rawName}` : rawName;
    const size = pax.size
      ? Number.parseInt(pax.size, 10)
      : readOctal(header, 124, 12);
    if (!Number.isFinite(size) || size < 0 || offset + size > bytes.length) {
      throw new AlephaError(
        "corrupt tar archive: entry exceeds archive bounds",
      );
    }
    const typeChar =
      header[156] === 0 ? "0" : String.fromCharCode(header[156]!);
    const body = bytes.subarray(offset, offset + size);
    offset += size + pad(size);

    if (typeChar === "x") {
      Object.assign(pax, parsePax(body));
      continue;
    }
    if (typeChar === "g") {
      // Global PAX header: ignore safely.
      continue;
    }

    const name = pax.path ?? ustarName;
    pax = {};

    if (typeChar === "5") {
      // Directory entry: validate path safety and skip (caller creates 0700 parents).
      assertSafeTarPath(name);
      continue;
    }
    if (typeChar !== "0") {
      throw new AlephaError(
        `refusing non-regular tar entry "${name}" (type "${typeChar}")`,
      );
    }
    const safePath = assertSafeTarPath(name);
    entries.push({ path: safePath, data: new Uint8Array(body) });
  }
  return entries;
};
