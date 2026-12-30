import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BunInstaller } from "../../src/upgrade/BunInstaller.ts";
import {
  type InTotoStatement,
  Provenance,
} from "../../src/upgrade/Provenance.ts";

/**
 * A fake npm registry serving `@alepha/bay` and a fake Bun release, both on
 * one local port, for the installer and upgrade specs. The registry also
 * answers npm's attestation endpoint, with an unsigned statement that
 * {@link UnsignedProvenance} reads in place of a Sigstore bundle: the
 * signature check itself is proved against a real npm attestation in
 * `upgrade.spec.ts`.
 */
export interface FakeBay {
  version: string;
  bun: string;
  /** Leave the attestation out. */
  unattested?: boolean;
  /** Claim another workflow in the statement. */
  workflow?: string;
}

export interface FakeRelease {
  url: string;
  registry: string;
  buns: string;
  requests: string[];
  stop: () => Promise<void>;
}

const run = async (cmd: string[], cwd: string) => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "ignore", stderr: "pipe" });
  if ((await proc.exited) !== 0) {
    throw new Error(
      `${cmd.join(" ")}: ${await new Response(proc.stderr).text()}`,
    );
  }
};

/**
 * A Bay tarball whose `bay.js` answers `version --json` and nothing else.
 */
const bayTarball = async (bay: FakeBay) => {
  const dir = await mkdtemp(join(tmpdir(), "bay-pkg-"));
  await mkdir(join(dir, "package", "dist"), { recursive: true });
  await writeFile(
    join(dir, "package", "package.json"),
    JSON.stringify({
      name: "@alepha/bay",
      version: bay.version,
      bin: "dist/bay.js",
      bay: { bun: bay.bun },
    }),
  );
  await writeFile(
    join(dir, "package", "dist", "bay.js"),
    [
      "#!/usr/bin/env bun",
      `if (process.env.FAKE_BAY_ARGV) require("node:fs").writeFileSync(process.env.FAKE_BAY_ARGV, JSON.stringify(process.argv.slice(2)));`,
      `if (process.argv.includes("version")) console.log(JSON.stringify({ version: ${JSON.stringify(bay.version)} }));`,
      "",
    ].join("\n"),
  );
  await run(["tar", "-czf", "bay.tgz", "package"], dir);
  const bytes = new Uint8Array(await readFile(join(dir, "bay.tgz")));
  const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(bytes).digest("base64")}`;
  const sha512 = new Bun.CryptoHasher("sha512").update(bytes).digest("hex");
  return { bytes, integrity, sha512 };
};

/**
 * A Bun release zip whose `bun` says `version` to `--version` and runs the
 * real Bun otherwise.
 */
const bunZip = async (version: string) => {
  const asset = BunInstaller.bunAsset(process.platform, process.arch);
  const dir = await mkdtemp(join(tmpdir(), "bun-rel-"));
  await mkdir(join(dir, asset));
  const bun = join(dir, asset, "bun");
  await writeFile(
    bun,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\nexec ${process.execPath} "$@"\n`,
  );
  await chmod(bun, 0o755);
  const bytes = storedZip([
    { name: `${asset}/`, mode: 0o40755 },
    { name: `${asset}/bun`, mode: 0o100755, data: await readFile(bun) },
  ]);
  return { asset, bytes };
};

/**
 * A zip of `entries`, stored uncompressed, written here rather than by the
 * `zip` binary, which a host may not have (#Q5287): only the installer's
 * `unzip` side is under test. Each entry says it was made on Unix and carries
 * its mode, so `unzip` restores the `bun` it extracts as executable.
 */
export const storedZip = (
  entries: Array<{ name: string; mode: number; data?: Uint8Array }>,
): Uint8Array<ArrayBuffer> => {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const data = entry.data ?? new Uint8Array();
    const crc = Bun.hash.crc32(data);
    const local = new Uint8Array(30 + name.length + data.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true); // version needed: 2.0
    l.setUint16(8, 0, true); // stored
    l.setUint16(12, 0x21, true); // 1980-01-01
    l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true);
    l.setUint32(22, data.length, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, (3 << 8) | 20, true); // made by Unix, 2.0
    c.setUint16(6, 20, true);
    c.setUint16(10, 0, true);
    c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true);
    // The Unix mode in the high half, and MS-DOS's directory bit.
    c.setUint32(
      38,
      ((entry.mode << 16) | (entry.name.endsWith("/") ? 0x10 : 0)) >>> 0,
      true,
    );
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const size = centrals.reduce((sum, it) => sum + it.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, size, true);
  e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + size + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

export const fakeRelease = async (
  bays: FakeBay[],
  options: {
    corruptBun?: string;
    transientBunFailures?: number;
    /** npm's dist-tags; `latest` is the last of `bays` unless named here. */
    tags?: Record<string, string>;
  } = {},
): Promise<FakeRelease> => {
  const tarballs = new Map<string, Awaited<ReturnType<typeof bayTarball>>>();
  for (const bay of bays) {
    tarballs.set(bay.version, await bayTarball(bay));
  }
  const zips = new Map<string, Awaited<ReturnType<typeof bunZip>>>();
  for (const version of new Set(bays.map((it) => it.bun))) {
    zips.set(version, await bunZip(version));
  }
  const tags: Record<string, string | undefined> = {
    latest: bays.at(-1)?.version,
    ...options.tags,
  };
  const requests: string[] = [];
  const bunFailuresLeft = new Map<string, number>();

  const server = Bun.serve({
    port: 0,
    fetch(request): Response {
      const url = new URL(request.url);
      const path = decodeURIComponent(url.pathname);
      requests.push(path);
      const base = url.origin;
      const meta = (bay: FakeBay) => {
        const tarball = tarballs.get(bay.version);
        return {
          name: "@alepha/bay",
          version: bay.version,
          bin: "dist/bay.js",
          bay: { bun: bay.bun },
          dist: {
            integrity: tarball?.integrity,
            tarball: `${base}/registry/@alepha/bay/-/bay-${bay.version}.tgz`,
          },
        };
      };

      if (path === "/registry/@alepha/bay") {
        return Response.json({
          name: "@alepha/bay",
          "dist-tags": tags,
          versions: Object.fromEntries(
            bays.map((it) => [it.version, meta(it)]),
          ),
        });
      }
      const one = /^\/registry\/@alepha\/bay\/([^/]+)$/.exec(path);
      if (one) {
        const wanted = tags[one[1] as string] ?? one[1];
        const bay = bays.find((it) => it.version === wanted);
        return bay
          ? Response.json(meta(bay))
          : new Response("{}", { status: 404 });
      }
      const tgz = /^\/registry\/@alepha\/bay\/-\/bay-(.+)\.tgz$/.exec(path);
      if (tgz?.[1] && tarballs.has(tgz[1])) {
        return new Response(tarballs.get(tgz[1])?.bytes);
      }
      const att =
        /^\/registry\/-\/npm\/v1\/attestations\/@alepha\/bay@(.+)$/.exec(path);
      if (att) {
        const bay = bays.find((it) => it.version === att[1]);
        const tarball = bay && tarballs.get(bay.version);
        if (!bay || !tarball || bay.unattested) {
          return new Response("{}", { status: 404 });
        }
        const statement: InTotoStatement = {
          predicateType: Provenance.SLSA_PROVENANCE_V1,
          subject: [
            {
              // As npm writes it: the scope's `@` percent-encoded.
              name: `pkg:npm/%40alepha/bay@${bay.version}`,
              digest: { sha512: tarball.sha512 },
            },
          ],
          predicate: {
            buildDefinition: {
              externalParameters: {
                workflow: {
                  repository: "https://github.com/alepha-dev/alepha",
                  path: bay.workflow ?? ".github/workflows/release.yml",
                },
              },
            },
          },
        };
        return Response.json({
          attestations: [
            {
              predicateType: Provenance.SLSA_PROVENANCE_V1,
              bundle: { statement },
            },
          ],
        });
      }
      const bun = /^\/bun\/bun-v([^/]+)\/(.+)$/.exec(path);
      if (bun?.[1] && bun[2]) {
        const zip = zips.get(bun[1]);
        if (!zip) return new Response("no", { status: 404 });
        if (options.transientBunFailures) {
          const left =
            bunFailuresLeft.get(path) ?? options.transientBunFailures;
          if (left > 0) {
            bunFailuresLeft.set(path, left - 1);
            return new Response("temporary failure", { status: 503 });
          }
        }
        if (bun[2] === "SHASUMS256.txt") {
          const sum =
            options.corruptBun === bun[1]
              ? "0".repeat(64)
              : new Bun.CryptoHasher("sha256").update(zip.bytes).digest("hex");
          return new Response(`${sum}  ${zip.asset}.zip\n`);
        }
        if (bun[2] === `${zip.asset}.zip`) {
          return new Response(zip.bytes);
        }
      }
      return new Response("not found", { status: 404 });
    },
  });
  const url = `http://localhost:${server.port}`;
  return {
    url,
    registry: `${url}/registry`,
    buns: `${url}/bun`,
    requests,
    stop: () => server.stop(true),
  };
};

/**
 * Reads the statement the fake registry put in place of a Sigstore bundle;
 * everything after the signature check is the real code.
 */
export class UnsignedProvenance extends Provenance {
  protected override verifyBundle(json: unknown): InTotoStatement {
    return (json as { statement: InTotoStatement }).statement;
  }
}
