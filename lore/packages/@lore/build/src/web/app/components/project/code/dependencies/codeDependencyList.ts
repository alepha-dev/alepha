import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import type { CodeDependencyUpdate } from "../../../../../../api/schemas/codeDependencyUpdateSchema.ts";

/**
 * What the list is filtered by: an update its range accepts, one it does
 * not, none, or no answer.
 */
export const CODE_DEPENDENCY_KINDS = [
  "range",
  "latest",
  "same",
  "unknown",
] as const;

export type CodeDependencyKind = (typeof CODE_DEPENDENCY_KINDS)[number];

/**
 * A version a package can move to, and how far it is.
 */
export interface CodeDependencyTarget {
  version: string;
  update: CodeDependencyUpdate;
}

export const codeDependencyKey = (it: CodeDependencyResource): string =>
  `${it.name}@${it.installed}`;

export const isDependencyBehind = (it: CodeDependencyResource): boolean =>
  it.update !== "same" && it.update !== "unknown";

/**
 * The newest version a caret on the installed one accepts, an exact version
 * included.
 */
export const codeDependencyInRange = (
  it: CodeDependencyResource,
): CodeDependencyTarget | undefined => {
  if (it.update === "minor" || it.update === "patch") {
    return { version: it.latest!, update: it.update };
  }
  if (!it.inRange) return undefined;
  const minor = (version: string) => version.split(".")[1];
  return {
    version: it.inRange,
    update: minor(it.inRange) === minor(it.installed) ? "patch" : "minor",
  };
};

/**
 * The newest version, when that range leaves it out.
 */
export const codeDependencyLatest = (
  it: CodeDependencyResource,
): CodeDependencyTarget | undefined =>
  it.update === "major" ? { version: it.latest!, update: "major" } : undefined;

export const codeDependencyKinds = (
  it: CodeDependencyResource,
): CodeDependencyKind[] => {
  if (it.update === "same" || it.update === "unknown") return [it.update];
  const kinds: CodeDependencyKind[] = [];
  if (codeDependencyInRange(it)) kinds.push("range");
  if (codeDependencyLatest(it)) kinds.push("latest");
  return kinds;
};

/**
 * The `^` or `~` the package is asked for with, when what follows it is the
 * installed version: an older range (`^4.0.0` for 4.6.0) would read as
 * another version.
 */
export const codeDependencyPrefix = (it: CodeDependencyResource): string => {
  const range = it.usedIn[0]?.range ?? "";
  return /^[\^~]/.test(range) && range.slice(1) === it.installed
    ? range[0]!
    : "";
};

/**
 * A version as a number that sorts, prerelease aside.
 */
export const codeDependencyRank = (
  version: string | undefined,
): number | undefined =>
  version
    ?.split("-")[0]!
    .split(".")
    .reduce((rank, part) => rank * 100_000 + (Number(part) || 0), 0);

/**
 * Every `package.json` that asks for one of `packages`, the root's first.
 */
export const codeDependencyManifests = (
  packages: CodeDependencyResource[],
): string[] =>
  [
    ...new Set(packages.flatMap((it) => it.usedIn.map((use) => use.manifest))),
  ].sort(
    (a, b) =>
      Number(a.includes("/")) - Number(b.includes("/")) || a.localeCompare(b),
  );

/**
 * The package's page, for one npm has or may have.
 */
export const codeDependencyNpmUrl = (
  it: CodeDependencyResource,
): string | undefined =>
  !it.unknown || it.unknown === "unanswered"
    ? `https://www.npmjs.com/package/${it.name}`
    : undefined;
