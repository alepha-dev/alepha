/**
 * Tries the packed `@alepha/bay` the way a person would before installing
 * it: pack it, install the tarball into an empty folder, then run it
 * through `bunx` (`version`, and `start --user --foreground` until it says it
 * runs, then SIGTERM).
 *
 * It also checks what the tarball holds: `dist/bay.js`, every guide under
 * `docs/` (which `bay docs` prints, #Q5268), the package.json and the readme
 * or licence npm adds, no source and no runtime dependency.
 *
 * Run after `yarn build`.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pkg from "../package.json" with { type: "json" };
import { checkBay, exec, fail } from "./smoke-checks.ts";

const root = join(import.meta.dir, "..");

if ((pkg as { dependencies?: object }).dependencies) {
  fail("@alepha/bay must have no runtime dependencies: everything is bundled");
}

const work = await mkdtemp(join(tmpdir(), "bay-smoke-"));
try {
  // `yarn pack`, not `bun pm pack`: Bun cannot resolve the `workspace:*`
  // devDependencies of a Yarn workspace, and Yarn rewrites them.
  await exec(["yarn", "pack", "--out", join(work, "bay.tgz")], root);
  const tarball = (await readdir(work)).find((it) => it.endsWith(".tgz"));
  if (!tarball) {
    fail("yarn pack wrote no tarball");
  }

  const listing = await exec(["tar", "-tzf", join(work, tarball)], work);
  const files = listing.trim().split("\n").sort();
  const allowed =
    /^package\/(dist\/bay\.js|docs\/\d+-[a-z-]+\/\d+-[a-z0-9-]+\.md|package\.json|README\.md|LICENSE)$/;
  const extra = files.filter((it) => !allowed.test(it));
  if (extra.length > 0 || !files.includes("package/dist/bay.js")) {
    fail(`the tarball holds ${files.join(", ")}`);
  }
  // Every guide of the repository is in it: `bay docs` reads them there.
  const guides = (await readdir(join(root, "docs"), { recursive: true }))
    .filter((it) => it.endsWith(".md"))
    .map((it) => `package/docs/${it.split("\\").join("/")}`);
  const missing = guides.filter((it) => !files.includes(it));
  if (!guides.length || missing.length) {
    fail(
      `the tarball lacks the guides ${missing.join(", ") || "(none found)"}`,
    );
  }

  const project = join(work, "try");
  await exec(["mkdir", "-p", project], work);
  await exec(["bun", "init", "-y"], project);
  await exec(["bun", "add", join(work, tarball)], project);

  const version = await checkBay(["bunx", "bay"], project, work);
  console.log(
    `smoke: ${tarball} installs, answers ${version.version} on Bun ${version.bun}, starts and stops`,
  );
} finally {
  await rm(work, { recursive: true, force: true });
}
