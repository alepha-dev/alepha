import { Kbd } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Search } from "lucide-react";
import type { ReactElement } from "react";

import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { spotlightOpenAtom } from "../../../atoms/spotlightOpenAtom.ts";

/**
 * The search bar centred in a project's header (#Q6660), which opens the
 * command palette and shows its shortcut.
 *
 * A button drawn as a field, never an input, for the reason
 * `HeaderSearchButton` gives: typing happens in the palette's own input.
 * That icon takes over where the header is too narrow for this bar, so one
 * of the two is on screen at any width.
 */
const HeaderSearchBar = (): ReactElement | null => {
  const { tr } = useI18n();
  const [, setSpotlight] = useStore(spotlightOpenAtom);
  const [project] = useStore(currentProjectAtom);

  if (project?.id === undefined) {
    return null;
  }

  return (
    <button
      type="button"
      data-testid={HeaderSearchBar.TEST_ID}
      onClick={() => setSpotlight({ open: true })}
      className="bg-background text-muted-foreground hover:border-ring/50 hover:text-foreground focus-visible:ring-ring/50 dark:bg-input/30 flex h-8 w-full items-center gap-2 rounded-md border px-2.5 text-sm transition-colors outline-none focus-visible:ring-[3px]"
    >
      <Search className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-start">
        {tr("header.actions.searchBar")}
      </span>
      <Kbd>⌘K</Kbd>
    </button>
  );
};

HeaderSearchBar.TEST_ID = "header-search-bar";

export default HeaderSearchBar;
