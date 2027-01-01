import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import type { CodeVendoredSource } from "../../../../../../api/schemas/codeVendoredSourceSchema.ts";
import { codeVendoredName, codeVendoredPoint } from "./codeVendoredSource.ts";

/**
 * The quest one package or several start: which versions, who asks for each
 * and what holds it back. The vendored source comes first, with the way to
 * move it: an edit in `.vendor` would stop the next sync.
 */
export const codeDependencyDraft = (
  packages: CodeDependencyResource[],
  vendored?: CodeVendoredSource,
): { title: string; description: string } => {
  if (vendored && packages.length === 0) {
    return {
      title: `Update the vendored ${codeVendoredName(vendored)} ${moveOf(vendored)}`,
      description: `${vendoredOf(vendored)}\n\n${SYNC}`,
    };
  }
  const [first] = packages;
  if (!vendored && packages.length === 1 && first) {
    return {
      title: `Update ${first.name} from ${first.installed} to ${first.latest ?? "latest"}`,
      description: [headOf(first), "", ...usesOf(first)].join("\n"),
    };
  }
  return {
    title: `Update ${packages.length + (vendored ? 1 : 0)} dependencies`,
    description: [
      ...(vendored
        ? [
            `- Vendored ${codeVendoredName(vendored)}, ${moveOf(vendored)}. ${vendoredOf(vendored)} ${SYNC}`,
          ]
        : []),
      ...packages.flatMap((it) => [
        `- ${headOf(it)}`,
        ...usesOf(it).map((line) => `  ${line}`),
      ]),
    ].join("\n"),
  };
};

const SYNC =
  "Run `alepha vendor sync`, then adapt the project's own code to what changed. Never edit a file in `.vendor`: the next sync would stop on it.";

/**
 * `from f13d153 to 805f248`.
 */
const moveOf = (it: CodeVendoredSource): string =>
  [
    it.current && `from ${codeVendoredPoint(it.current)}`,
    it.target && `to ${codeVendoredPoint(it.target)}`,
  ]
    .filter(Boolean)
    .join(" ");

/**
 * What it follows and how far behind it is. On an exact version, a sync
 * moves nothing until the version is changed.
 */
const vendoredOf = (it: CodeVendoredSource): string => {
  const follows =
    it.tag === "latest"
      ? `It follows \`latest\`, the last commit of \`${it.branch}\`,`
      : it.tag === "release"
        ? "It follows `release`, the newest release,"
        : `It stays on \`${it.tag}\``;
  const behind = `is ${it.commits} ${it.commits === 1 ? "commit" : "commits"} behind.`;
  return it.update === "latest"
    ? `${follows} and ${behind} Set \`tag: "${it.target?.version}"\` in \`vendor()\` of \`alepha.config.ts\` first.`
    : `${follows} and ${behind}`;
};

const headOf = (it: CodeDependencyResource): string =>
  `\`${it.name}\` ${it.installed}${it.latest ? `, latest ${it.latest}` : ""}.`;

const usesOf = (it: CodeDependencyResource): string[] =>
  it.usedIn.map(
    (use) =>
      `- \`${use.manifest}\`: \`${use.range}\`${use.dev ? ", dev" : ""}${
        use.pinnedBy === "exact"
          ? ", exact version"
          : use.pinnedBy
            ? `, pinned by \`${use.pinnedBy}\``
            : ""
      }`,
  );
