import type { CodeDependencies } from "../../../../../../api/schemas/codeDependenciesSchema.ts";
import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import { codeDependencyPrefix } from "./codeDependencyList.ts";

/**
 * The command that moves `packages` to their latest version in every
 * `package.json` that asks for them, each keeping its `^`, `~` or exact
 * version.
 *
 * `vendors`: the repository vendors a source. Yarn, pnpm and Bun then rewrite
 * the vendored `package.json` files that ask for the same package, on which
 * the next `alepha vendor sync` stops: they are put back, and installed again.
 * `sync`: that source is to move too, after them.
 */
export const codeDependencyCommand = (
  manager: NonNullable<CodeDependencies["manager"]>,
  packages: CodeDependencyResource[],
  options: { vendors?: boolean; sync?: boolean } = {},
): string =>
  [
    ...(packages.length > 0 ? [updateCommand(manager, packages)] : []),
    ...(packages.length > 0 && options.vendors && manager !== "npm"
      ? [
          "git checkout -- ':(glob).vendor/**/package.json'",
          `${manager} install`,
        ]
      : []),
    ...(options.sync ? [`${RUNNERS[manager]} alepha vendor sync`] : []),
  ].join(" && ");

/**
 * How each package manager runs a command of the project.
 */
const RUNNERS = {
  yarn: "yarn",
  pnpm: "pnpm exec",
  bun: "bunx",
  npm: "npx",
} as const;

const updateCommand = (
  manager: NonNullable<CodeDependencies["manager"]>,
  packages: CodeDependencyResource[],
): string => {
  const behind = packages.filter((it) => it.latest);
  const wanted = [
    ...new Map(
      behind.map((it) => [
        it.name,
        quote(`${it.name}@${codeDependencyPrefix(it)}${it.latest}`),
      ]),
    ).values(),
  ].join(" ");
  switch (manager) {
    case "yarn":
      return `yarn up ${wanted}`;
    case "pnpm":
      return `pnpm update -r ${wanted}`;
    case "bun": {
      // Bun keeps each range's own operator, and takes no version here.
      const names = new Set(behind.map((it) => quote(it.name)));
      return `bun update --latest -r ${[...names].join(" ")}`;
    }
    case "npm":
      return npmCommand(behind);
  }
};

/**
 * npm installs in the workspaces it is told, and writes a caret unless it is
 * told not to: one command per folder and per kind of range.
 */
const npmCommand = (packages: CodeDependencyResource[]): string => {
  const commands = new Map<string, string[]>();
  for (const it of packages) {
    for (const use of it.usedIn) {
      const slash = use.manifest.lastIndexOf("/");
      const folder = slash < 0 ? "" : use.manifest.slice(0, slash);
      const prefix = /^[\^~]/.exec(use.range)?.[0] ?? "";
      const command = [
        "npm install",
        ...(folder ? [`-w ${quote(folder)}`] : []),
        ...(prefix === "" ? ["--save-exact"] : []),
        ...(prefix === "~" ? ["--save-prefix '~'"] : []),
      ].join(" ");
      const wanted = quote(`${it.name}@${it.latest}`);
      const known = commands.get(command) ?? [];
      if (!known.includes(wanted)) commands.set(command, [...known, wanted]);
    }
  }
  return [...commands]
    .map(([command, wanted]) => `${command} ${wanted.join(" ")}`)
    .join(" && ");
};

/**
 * ⚠️ Names and folders come from the repository's files, and the command is
 * pasted in a shell.
 */
const quote = (word: string): string =>
  /^[\w@./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
