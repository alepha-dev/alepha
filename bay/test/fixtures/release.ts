import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bunAsset } from "../../src/upgrade/BunInstaller.ts";
import {
  type InTotoStatement,
  Provenance,
  SLSA_PROVENANCE_V1,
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
  const asset = bunAsset(process.platform, process.arch);
  const dir = await mkdtemp(join(tmpdir(), "bun-rel-"));
  await mkdir(join(dir, asset));
  const bun = join(dir, asset, "bun");
  await writeFile(
    bun,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\nexec ${process.execPath} "$@"\n`,
  );
  await chmod(bun, 0o755);
  await run(["zip", "-q", "-r", `${asset}.zip`, asset], dir);
  const bytes = new Uint8Array(await readFile(join(dir, `${asset}.zip`)));
  return { asset, bytes };
};

export const fakeRelease = async (
  bays: FakeBay[],
  options: { corruptBun?: string } = {},
): Promise<FakeRelease> => {
  const tarballs = new Map<string, Awaited<ReturnType<typeof bayTarball>>>();
  for (const bay of bays) {
    tarballs.set(bay.version, await bayTarball(bay));
  }
  const zips = new Map<string, Awaited<ReturnType<typeof bunZip>>>();
  for (const version of new Set(bays.map((it) => it.bun))) {
    zips.set(version, await bunZip(version));
  }
  const requests: string[] = [];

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
        const latest = bays.at(-1)?.version;
        return Response.json({
          name: "@alepha/bay",
          "dist-tags": { latest },
          versions: Object.fromEntries(
            bays.map((it) => [it.version, meta(it)]),
          ),
        });
      }
      const one = /^\/registry\/@alepha\/bay\/(latest|\d+\.\d+\.\d+)$/.exec(
        path,
      );
      if (one) {
        const bay =
          one[1] === "latest"
            ? bays.at(-1)
            : bays.find((it) => it.version === one[1]);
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
          predicateType: SLSA_PROVENANCE_V1,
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
            { predicateType: SLSA_PROVENANCE_V1, bundle: { statement } },
          ],
        });
      }
      const bun = /^\/bun\/bun-v([^/]+)\/(.+)$/.exec(path);
      if (bun?.[1] && bun[2]) {
        const zip = zips.get(bun[1]);
        if (!zip) return new Response("no", { status: 404 });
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
