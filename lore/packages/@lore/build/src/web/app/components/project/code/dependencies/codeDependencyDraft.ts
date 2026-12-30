import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";

/**
 * The quest a package's panel starts: which versions, who asks for it and
 * what holds it back.
 */
export const codeDependencyDraft = (
  it: CodeDependencyResource,
): { title: string; description: string } => ({
  title: `Update ${it.name} from ${it.installed} to ${it.latest ?? "latest"}`,
  description: [
    `\`${it.name}\` ${it.installed}${it.latest ? `, latest ${it.latest}` : ""}.`,
    "",
    ...it.usedIn.map(
      (use) =>
        `- \`${use.manifest}\`: \`${use.range}\`${use.dev ? ", dev" : ""}${
          use.pinnedBy === "exact"
            ? ", exact version"
            : use.pinnedBy
              ? `, pinned by \`${use.pinnedBy}\``
              : ""
        }`,
    ),
  ].join("\n"),
});
