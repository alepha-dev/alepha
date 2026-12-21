import type { PageOutlineEntry } from "@alepha/ui";

/** The entities the docs generator writes into an attribute value. */
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
};

const decode = (value: string): string =>
  value.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, name: string) =>
    String(ENTITIES[name]),
  );

/**
 * The "On this page" entries of a generated doc page, read from its HTML.
 *
 * The generator marks each heading's anchor with `id` and `data-outline`
 * (and `data-outline-level` below the first level). `PageOutline` reads the
 * same marks from the DOM, but only once mounted: passing them for the first
 * render puts the rail in the prerendered page, so the content does not
 * narrow when it appears after hydration.
 */
export const outlineEntries = (html: string): PageOutlineEntry[] => {
  const entries: PageOutlineEntry[] = [];
  // Quote-aware: the generator escapes only `"` in a heading's text, so a
  // `>` inside an attribute value (a heading about `<Link>`) must not end the
  // tag before `data-outline` is read.
  for (const [tag] of html.matchAll(/<[a-z][a-z0-9]*\s(?:[^>"]|"[^"]*")*>/gi)) {
    const attrs = new Map<string, string>();
    for (const [, name, value] of tag.matchAll(/\s([\w-]+)="([^"]*)"/g)) {
      attrs.set(name.toLowerCase(), value);
    }
    const id = attrs.get("id");
    const outline = attrs.get("data-outline");
    if (!id || outline === undefined) continue;
    entries.push({
      id: decode(id),
      label: decode(outline) || decode(id),
      level: Number(attrs.get("data-outline-level")) || 1,
    });
  }
  return entries;
};
