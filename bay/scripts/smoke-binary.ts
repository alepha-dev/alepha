/**
 * Tries the binary `compile.ts` wrote as `smoke.ts` tries the npm package:
 *
 *     bun scripts/smoke-binary.ts <binary>
 *
 * The binary is copied into an empty folder and run from there, so nothing of
 * the repository is beside it.
 */
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkBay, fail } from "./smoke-checks.ts";

const binary = process.argv[2];
if (!binary) fail("name the binary to try");

const work = await mkdtemp(join(tmpdir(), "bay-smoke-binary-"));
try {
  const folder = join(work, "bin");
  await mkdir(folder);
  await copyFile(binary, join(folder, "bay"));
  const version = await checkBay([join(folder, "bay")], folder, work);
  console.log(
    `smoke: the binary answers ${version.version} on Bun ${version.bun}, prints its guides, starts and stops`,
  );
} finally {
  await rm(work, { recursive: true, force: true });
}
