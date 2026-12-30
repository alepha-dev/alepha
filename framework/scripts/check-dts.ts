import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, posix, relative, resolve } from "node:path";

/**
 * What the published declarations of a package must hold (#Q6090): every name
 * a `.d.ts` uses is one it imports, declares or finds among the globals.
 *
 * Nothing else notices when it does not. The repository typechecks against
 * source, and a consumer's `skipLibCheck` hides the unresolved name: the type
 * silently becomes `any`, or a key nobody can match.
 *
 * Run from a package's folder, after its build: `node <path>/check-dts.ts`.
 * `build-package.ts` calls the same two functions.
 */

/**
 * The errors that say a declaration names something it cannot reach: an
 * unknown name or namespace, and an import of a name its module does not
 * export. The others (`skipLibCheck: false` reports a dependency's own, and
 * modules a consumer installs only when it needs them) are not this check's.
 */
const UNRESOLVED = new Set([
  "TS2304", // Cannot find name.
  "TS2503", // Cannot find namespace.
  "TS2552", // Cannot find name, did you mean.
  "TS2305", // Module has no exported member.
  "TS2724", // Module has no exported member, did you mean.
  // A declaration that does not parse, as `(void 0).Element`: the bundler
  // writes it for `React.JSX.Element` when it bundles React's types (#Q6611).
  "TS1005", // `;` expected.
  "TS1109", // Expression expected.
  "TS1110", // Type expected.
  "TS1128", // Declaration or statement expected.
]);

/**
 * TypeScript 7 declares `$action[KIND] = ActionPrimitive` as a `[KIND]` member
 * and drops the import of `KIND`, which the source uses as a value only. Put
 * it back in every declaration that lost it, and answer how many did.
 *
 * It goes at the end of the file, where an import is as valid as at the top,
 * so the lines of the declaration map stay true.
 */
export const restoreKindImports = async (distDir: string): Promise<number> => {
  let restored = 0;
  for (const file of await declarationsOf(distDir)) {
    const content = await readFile(file, "utf8");
    if (!/^\s*\[KIND\]:/m.test(content)) continue;
    if (/^import\s[^;]*\bKIND\b[^;]*;/m.test(content)) continue;
    const line = 'import { KIND } from "alepha/internal";\n';
    const map = content.lastIndexOf("//# sourceMappingURL=");
    const body = map < 0 ? content : content.slice(0, map);
    await writeFile(
      file,
      `${body}${body.endsWith("\n") ? "" : "\n"}${line}${map < 0 ? "" : content.slice(map)}`,
    );
    restored++;
  }
  return restored;
};

/**
 * Compile the declarations of `<root>/dist` as a consumer without
 * `skipLibCheck` would, and answer one `<file>(<line>,<column>): <message>`
 * per name that does not resolve. The package's own subpaths resolve to its
 * `dist`, through the exports it publishes.
 */
export const findUnresolvedNames = async (root: string): Promise<string[]> => {
  const dist = join(root, "dist");
  if ((await declarationsOf(dist)).length === 0) {
    throw new Error(`check-dts: no declaration in ${dist}. Build first.`);
  }
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const paths: Record<string, string[]> = {};
  for (const [subpath, target] of Object.entries<any>(
    pkg.publishConfig?.exports ?? {},
  )) {
    if (typeof target?.types !== "string") continue;
    paths[posix.join(pkg.name, subpath)] = [resolve(root, target.types)];
  }

  // In the package's folder, so `types` and every bare import resolve as they
  // do for the package itself.
  const dir = join(root, "node_modules/.alepha");
  await mkdir(dir, { recursive: true });
  const config = join(dir, "tsconfig.check-dts.json");
  await writeFile(
    config,
    JSON.stringify({
      extends: join(root, "tsconfig.json"),
      compilerOptions: {
        noEmit: true,
        skipLibCheck: false,
        rootDir: "/",
        paths,
      },
      include: [`${dist}/**/*.d.ts`],
      exclude: [`${dist}/vendor`],
    }),
  );
  try {
    const output = await compile(config, root);
    return output.split("\n").filter((line) => {
      const match = /^(.+?)\(\d+,\d+\): error (TS\d+):/.exec(line);
      return (
        match !== null &&
        UNRESOLVED.has(match[2]!) &&
        !relative(dist, resolve(root, match[1]!)).startsWith("..")
      );
    });
  } finally {
    await rm(config, { force: true });
  }
};

/**
 * What `tsc` prints. It exits non-zero as soon as a dependency's declaration
 * has an error, so the exit code says nothing; one that printed no diagnostic
 * did not run.
 */
const compile = (config: string, cwd: string): Promise<string> => {
  const require = createRequire(import.meta.url);
  const tsc = join(
    dirname(require.resolve("typescript/package.json")),
    "bin/tsc",
  );
  return new Promise((done, fail) => {
    execFile(
      process.execPath,
      [tsc, "-p", config, "--pretty", "false"],
      { cwd, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        // An error about the config itself, with nothing compiled.
        const refused = /^(?:[^\n(]*tsconfig[^\n(]*\(\d+,\d+\): )?error TS/m;
        if (error && (!stdout.includes("error TS") || refused.test(stdout))) {
          fail(new Error(`check-dts: tsc failed.\n${stdout}${stderr}`));
          return;
        }
        done(stdout);
      },
    );
  });
};

const declarationsOf = async (dir: string): Promise<string[]> => {
  const files = await readdir(dir, { recursive: true }).catch(() => []);
  return files
    .filter((file) => file.endsWith(".d.ts"))
    .map((file) => join(dir, file))
    .sort();
};

if (import.meta.main) {
  const unresolved = await findUnresolvedNames(process.cwd());
  if (unresolved.length > 0) {
    console.error(
      [
        `check-dts: ${unresolved.length} name(s) of the published declarations resolve to nothing:`,
        ...unresolved.map((line) => `  ${line}`),
        "Import the name where the declaration can see it, or keep the member out of the public type.",
      ].join("\n"),
    );
    process.exit(1);
  }
}
