import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";

/**
 * The quest one package or several start: which versions, who asks for each
 * and what holds it back.
 */
export const codeDependencyDraft = (
  packages: CodeDependencyResource[],
): { title: string; description: string } => {
  const [first] = packages;
  if (packages.length === 1 && first) {
    return {
      title: `Update ${first.name} from ${first.installed} to ${first.latest ?? "latest"}`,
      description: [headOf(first), "", ...usesOf(first)].join("\n"),
    };
  }
  return {
    title: `Update ${packages.length} dependencies`,
    description: packages
      .flatMap((it) => [
        `- ${headOf(it)}`,
        ...usesOf(it).map((line) => `  ${line}`),
      ])
      .join("\n"),
  };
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
