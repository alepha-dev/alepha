import {
  Command,
  commandScore,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@alepha/ui/command";
import { IconFile } from "@tabler/icons-react";
import { useRouter } from "alepha/react/router";
import { useEffect, useMemo, useState } from "react";

import { type DocProduct, linkHref, trees } from "../../config/docs.ts";
import { flattenTree, type SearchableDoc } from "../../helpers/search.ts";

const PRODUCTS: Array<{ id: DocProduct; label: string }> = [
  { id: "", label: "Framework" },
  { id: "lore", label: "Lore" },
  { id: "bay", label: "Bay" },
];

type DocGroup = {
  key: string;
  label: string;
  items: SearchableDoc[];
};

/** A page's address inside its doc set, which is also how its row reads. */
const pathOf = (doc: SearchableDoc) =>
  doc.href.replace(/^\/(lore\/|bay\/)?docs\//, "");

/** Everything a page is found by: its name, its keywords and its path. */
const searchText = (doc: SearchableDoc) =>
  `${doc.name} ${doc.keywordsJoined} ${pathOf(doc)}`;

/**
 * A page whose NAME matches outranks one that only mentions the query in its
 * keywords: typing `entity` should land on `$entity`, not on a guide that
 * lists entities among twenty keywords.
 */
const rank = (doc: SearchableDoc, query: string) =>
  Math.max(
    commandScore(doc.name, query) * 2,
    commandScore(pathOf(doc), query) * 1.5,
    commandScore(searchText(doc), query),
  );

/**
 * The documentation search, on ⌘K or Ctrl+K: the same command palette Lore's
 * spotlight is, over every page of the three doc sets, grouped by product.
 *
 * The header's search button opens it by dispatching that shortcut.
 */
const CommandPalette = () => {
  const [open, setOpen] = useState(false);
  const router = useRouter();

  const groups: DocGroup[] = useMemo(
    () =>
      PRODUCTS.map((product) => ({
        key: product.id || "framework",
        label: product.label,
        items: flattenTree(trees[product.id]),
      })),
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const go = (doc: SearchableDoc) => {
    setOpen(false);
    if (doc.asset) {
      window.location.href = doc.href;
      return;
    }
    void router.push(linkHref(doc.href));
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Search documentation"
      description="Jump to a page of the Framework, Lore or Bay docs"
    >
      <Command<SearchableDoc>
        items={groups}
        itemToStringValue={searchText}
        filter={rank}
      >
        <CommandInput placeholder="Search the documentation" />
        <CommandEmpty>No page matches.</CommandEmpty>
        <CommandList>
          {(group: DocGroup) => (
            <CommandGroup
              key={group.key}
              items={group.items}
              heading={group.label}
            >
              {(doc: SearchableDoc) => (
                <CommandItem key={doc.href} value={doc} onClick={() => go(doc)}>
                  <IconFile aria-hidden="true" />
                  <span className="truncate">{doc.name}</span>
                  <span className="text-muted-foreground ms-auto truncate font-mono text-xs">
                    {pathOf(doc)}
                  </span>
                </CommandItem>
              )}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
};

export default CommandPalette;
