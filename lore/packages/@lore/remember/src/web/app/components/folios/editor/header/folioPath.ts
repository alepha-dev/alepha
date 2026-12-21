import { formatReference } from "@lore/core/web";

export interface FolioPathDirectory {
  id: string;
  shortId: number;
  name: string;
  parentId?: string | null;
}

/**
 * The directories from the root down to `id`. Stops on a parent cycle.
 */
export const directoryTrail = <T extends FolioPathDirectory>(
  directories: T[],
  id?: string | null,
): T[] => {
  const byId = new Map(directories.map((d) => [d.id, d]));
  const trail: T[] = [];
  const seen = new Set<string>();
  let at = id ? byId.get(id) : undefined;
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    trail.unshift(at);
    at = at.parentId ? byId.get(at.parentId) : undefined;
  }
  return trail;
};

/**
 * A place in Folios as it is written for an agent: the project's slug, the
 * directories and the title, `acme/articles/cloudflare`.
 */
export const folioPath = (
  projectSlug: string,
  directories: { name: string }[],
  title?: string,
): string =>
  [projectSlug, ...directories.map((d) => d.name), title]
    .filter(Boolean)
    .join("/");

export interface FolioCopyForm {
  id: "agents" | "reference" | "link" | "cli";
  labelKey: string;
  value: string;
}

/**
 * The four ways a folio is written elsewhere, the agents' one first: it
 * names the place and carries the number that finds it.
 */
export const folioCopyForms = (input: {
  projectSlug: string;
  path: string;
  shortId: number;
  url: string;
}): FolioCopyForm[] => {
  const reference = formatReference("folio", input.shortId);
  return [
    {
      id: "agents",
      labelKey: "folios.path.agents",
      value: `${input.path} (${reference})`,
    },
    {
      id: "reference",
      labelKey: "folios.path.reference",
      value: `[[${reference}]]`,
    },
    { id: "link", labelKey: "folios.path.link", value: input.url },
    {
      id: "cli",
      labelKey: "folios.path.cli",
      value: `lore folio get F${input.shortId} -p ${input.projectSlug}`,
    },
  ];
};
