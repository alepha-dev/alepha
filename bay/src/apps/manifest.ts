import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AlephaError } from "alepha";

/**
 * The `manifest.json` at the root of an `alepha pack` artifact: the
 * project's name, its runtime slices, and the resources it uses.
 */
export const MANIFEST_PATH = "manifest.json";
export const PUBLIC_DIR = "public";

export interface AppManifest {
  name: string;
  runtime: "node" | "bun" | "static";
  /** The major only, e.g. "26". */
  runtimeVersion?: string;
  entry?: string;
  resources: {
    database: boolean;
    bucket: boolean;
    kv: boolean;
    queue: boolean;
  };
  crons: string[];
}

const runnable = (runtime: string) => runtime === "node" || runtime === "bun";

export const isStatic = (m: AppManifest): boolean => m.runtime === "static";

/**
 * Read and validate the manifest of an unpacked release. `slice` names
 * the runtime slice to run; empty takes the first runnable one.
 */
export const loadManifest = (
  releaseDir: string,
  slice?: string,
): AppManifest => {
  const path = join(releaseDir, MANIFEST_PATH);
  if (!existsSync(path)) {
    if (existsSync(join(releaseDir, "dist", MANIFEST_PATH))) {
      throw new AlephaError(
        `${MANIFEST_PATH} is missing, but dist/manifest.json is present: this release predates the flat artifact layout, where the archive root is the contents rather than a dist/ wrapper; rebuild and redeploy the app`,
      );
    }
    throw new AlephaError(
      `the artifact has no ${MANIFEST_PATH}; it is not an \`alepha pack\` artifact`,
    );
  }
  let raw: Record<string, any>;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new AlephaError(`parse manifest: ${(error as Error).message}`);
  }
  const slices: Array<Record<string, any>> = Array.isArray(raw.runtimes)
    ? raw.runtimes
    : [];
  if (!slices.length) {
    throw new AlephaError(
      "manifest declares no runtimes; this artifact predates manifest v2, rebuild it with a current `alepha build`",
    );
  }
  let picked = slices.find((s) => runnable(String(s.runtime))) ?? slices[0]!;
  if (slice) {
    const named = slices.find((s) => s.runtime === slice);
    if (!named) {
      throw new AlephaError(
        `artifact has no "${slice}" slice (it declares: ${slices.map((s) => s.runtime).join(", ")}); rebuild it with that runtime in \`build.runtime\`, or deploy without naming one`,
      );
    }
    picked = named;
  }
  const resources = raw.resources ?? {};
  const m: AppManifest = {
    name: String(raw.project ?? ""),
    runtime: picked.runtime,
    runtimeVersion: picked.runtimeVersion
      ? String(picked.runtimeVersion)
      : undefined,
    entry: picked.entry ? String(picked.entry) : undefined,
    resources: {
      database: Boolean(resources.hasDatabase),
      bucket: Boolean(resources.hasBucket),
      kv: Boolean(resources.hasKV),
      queue: Boolean(resources.hasQueue),
    },
    crons: Array.isArray(raw.crons) ? raw.crons.map(String) : [],
  };
  validateManifest(m);
  return m;
};

export const validateManifest = (m: AppManifest): void => {
  if (!m.name) throw new AlephaError("manifest has no project name");
  switch (m.runtime) {
    case "node":
    case "bun":
      if (!m.entry) {
        throw new AlephaError(
          `artifact declares runtime "${m.runtime}" but names no entry file; rebuild it with a current \`alepha build\`, which writes one per slice`,
        );
      }
      if (m.entry.startsWith("/") || m.entry.split("/").includes("..")) {
        throw new AlephaError(
          `the entry file "${m.entry}" is outside the release`,
        );
      }
      break;
    case "static": {
      const r = m.resources;
      if (r.database || r.bucket || r.kv || r.queue) {
        throw new AlephaError(
          'artifact declares runtime "static" but also declares resources; a static site runs no process and cannot use a database, bucket, KV or queue: rebuild with `alepha build --runtime=node` if the app needs them',
        );
      }
      break;
    }
    case "workerd" as string:
      throw new AlephaError(
        'artifact was built for Cloudflare Workers (runtime "workerd") and cannot run under a self-hosted runtime; rebuild with `alepha build --runtime=node,workerd`',
      );
    default:
      throw new AlephaError(
        `unsupported runtime "${m.runtime}" (expected node, bun or static)`,
      );
  }
  if (m.runtimeVersion?.includes(".")) {
    throw new AlephaError(
      `runtimeVersion "${m.runtimeVersion}" pins an exact version; declare a major (e.g. "${m.runtimeVersion.split(".")[0]}") so runtime updates stay central`,
    );
  }
};
