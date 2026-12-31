/**
 * Compiles Bay to one executable with Bun's AOT, for this machine's platform:
 *
 *     bun scripts/compile.ts --outfile <path>
 *
 * Nothing publishes it: machines run the npm package. It exists so that CI
 * says when a change breaks Bay under AOT (Nightly's `bay-aot`).
 *
 * The guides `bay docs` prints are files beside `dist/bay.js` in the npm
 * package. A binary has no such folder, so the entry compiled here first
 * hands them to `BayDocs` as text.
 */
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = join(import.meta.dir, "..");
const MINIMUM = "1.5.0";

// An older Bun ignores `--aot` without a word, and the binary would prove
// nothing.
if (Bun.semver.order(Bun.version, MINIMUM) < 0) {
  console.error(
    `compile: AOT needs Bun ${MINIMUM} or later, this is ${Bun.version}`,
  );
  process.exit(1);
}

const flag = process.argv.indexOf("--outfile");
const outfile = flag > 0 ? process.argv[flag + 1] : undefined;
if (!outfile) {
  console.error("compile: --outfile <path> is missing");
  process.exit(1);
}

const docs = join(root, "docs");
const guides = (await readdir(docs, { recursive: true }))
  .map((it) => it.replaceAll("\\", "/"))
  .filter((it) => it.endsWith(".md"))
  .sort();

const work = await mkdtemp(join(tmpdir(), "bay-compile-"));
try {
  // Two modules: `bay.ts` runs the command as it is imported, so the guides
  // are set by an import that comes before it.
  await writeFile(
    join(work, "guides.ts"),
    [
      `import { BayDocs } from ${JSON.stringify(join(root, "src/core/BayDocs.ts"))};`,
      ...guides.map(
        (it, i) =>
          `import guide${i} from ${JSON.stringify(join(docs, it))} with { type: "text" };`,
      ),
      `BayDocs.embedded = { ${guides.map((it, i) => `${JSON.stringify(it)}: guide${i}`).join(", ")} };`,
      "",
    ].join("\n"),
  );
  const entry = join(work, "bay.ts");
  await writeFile(
    entry,
    `import "./guides.ts";\nimport ${JSON.stringify(join(root, "src/bin/bay.ts"))};\n`,
  );

  const target = resolve(outfile);
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      "--compile",
      "--aot",
      "--keep-names",
      "--trim",
      `--outfile=${target}`,
      entry,
    ],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  const code = await build.exited;
  if (code !== 0) process.exit(code);
  const { size } = await stat(target);
  console.log(
    `${target} ${(size / 1024 / 1024).toFixed(0)} MB, compiled with Bun ${Bun.version}, ${guides.length} guides`,
  );
} finally {
  await rm(work, { recursive: true, force: true });
}
