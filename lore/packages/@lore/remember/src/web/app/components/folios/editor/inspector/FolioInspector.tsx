import { Button, cn, PaneTabs, PaneTabsPanel } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, PanelRightClose } from "lucide-react";
import type { ReactElement } from "react";

import type { FolioResource as Folio } from "../../../../../../api/schemas/folioResourceSchema.ts";
import FolioHistoryTab from "./FolioHistoryTab.tsx";
import FolioInfoTab from "./FolioInfoTab.tsx";
import { folioInspectorTabs } from "./folioInspectorTabs.ts";
import FolioLinksTab from "./FolioLinksTab.tsx";
import FolioOutlineTab from "./FolioOutlineTab.tsx";
import FolioPinnedBudget from "./FolioPinnedBudget.tsx";

export type FolioInspectorTab = "outline" | "info" | "history" | "links";

export interface FolioInspectorProps {
  /**
   * `undefined` in create mode — the History and Links tabs need a saved
   * row (revisions and resolved wiki-links both require one); the Outline
   * tab works either way, since it only parses `content`.
   */
  folio?: Folio;
  /**
   * The document's live markdown — same buffer the editor shows, so the
   * Outline tab (and the pinned-budget footer) never lag behind typing.
   */
  content: string;
  tab: FolioInspectorTab;
  onTabChange: (tab: FolioInspectorTab) => void;
  /**
   * Closes the pane from the control at the end of its own tab row —
   * `view.inspector`, the same handler ⇧⌘\ and View▸ drive.
   */
  onCollapse: () => void;
  /**
   * `useFolioDraft`'s `revisionsAt` — threaded through to
   * `FolioHistoryTab` so it re-fetches after a save that happened while
   * History wasn't the active tab (see that component's own doc). Not in
   * the brief's original interface; added after finding live that the
   * revision list otherwise went stale the moment the user saved from
   * Outline or Links.
   *
   * It was `savedAt` until it turned out to move on every autosave: the
   * server folds a writing session into one revision, so the list this
   * refetched was almost always the list already on screen.
   */
  revisionsAt?: string;
  /**
   * Bubbled up from the History tab after a successful revert — see
   * `useFolioActions.applyReverted`'s doc for why the sync has to happen
   * there rather than by re-reading `props.folio`. Typed `Promise<void>`
   * — `FolioHistoryTab.handleRevert` `await`s it, and that `await` is
   * load-bearing (see that prop's own doc there).
   */
  onReverted: (folio: Folio) => Promise<void>;
  /**
   * An attachment was renamed: see `FolioAttachmentsProps.onRenamed`.
   */
  onAttachmentRenamed?: (from: string, to: string) => void;
  /**
   * The editor's contenteditable root (or an ancestor of it) — threaded
   * down to the Outline tab only. `null` until the editor mounts.
   */
  contentElement: HTMLElement | null;
  /**
   * See `FolioOutlineTabProps.scrollToLine`.
   */
  scrollToLine?: (line: number) => boolean;
  /**
   * True while the open folio is end-to-end encrypted. Its files are
   * then neither renamed nor deleted: the text naming them is ciphertext.
   */
  protectedFolio?: boolean;
  /**
   * Drawn in the phone's bottom sheet, whose width it takes.
   */
  sheet?: boolean;
}

/**
 * The right-hand inspector: a 320px pane with three tabs (Outline for a
 * text, Info for a file / History / Links) and a pinned-context budget footer shown only for
 * pinned folios. Mounted from `FolioWorkspaceContent.tsx`, inside the page
 * that remounts per folio, unlike the tree pane, because every tab here needs
 * something that lives in that subtree (the draft's live content,
 * `useFolioActions`'s revert sync). Its OPEN/CLOSED state and active tab
 * come from `FolioWorkspaceShell` instead, in the `/folios` layout, for the
 * same reason the tree lives there: a boolean owned by the page would reset
 * to its default on every folio-to-folio navigation.
 */
const FolioInspector = (props: FolioInspectorProps): ReactElement => {
  const { tr } = useI18n();
  const tabs = folioInspectorTabs(props.folio?.type);
  // The tab is kept from one folio to the next, whose first one may differ.
  const tab = tabs.some((t) => t.id === props.tab) ? props.tab : tabs[0].id;

  return (
    <div
      data-slot="folio-inspector"
      className={cn(
        "flex h-full min-h-0 flex-none flex-col overflow-hidden",
        props.sheet ? "w-full" : "border-border w-[320px] border-l",
      )}
    >
      <PaneTabs
        aria-label={tr("folios.editor.action.toggle-inspector")}
        value={tab}
        onChange={props.onTabChange}
        tabs={tabs.map((t) => ({ id: t.id, label: tr(t.labelKey) }))}
        trailing={
          <Button
            type="button"
            size="icon-sm"
            variant="minimal"
            onClick={props.onCollapse}
            aria-label={tr("folios.editor.inspector.collapse")}
            title={tr("folios.editor.inspector.collapse")}
          >
            {props.sheet ? (
              <ChevronDown className="size-4" />
            ) : (
              <PanelRightClose className="size-3.5" />
            )}
          </Button>
        }
      />

      {/*
        All tabs stay mounted; only the active one is shown (`hidden`, not
        a conditional unmount) — it keeps each tab's local state (History's
        expanded row, Outline's scroll) across a tab switch.

        History used to fetch `listHistory` from a plain mount effect, and
        that made staying mounted load-bearing rather than merely nice:
        Outline is the DEFAULT tab, so unmounting the others would have
        left the meta bar reading a false "0 revisions" until the user
        clicked over. Neither half of that is true anymore — the meta bar
        is gone, and History takes an `active` flag so a folio open no
        longer pays for a revision list nobody is looking at.
      */}
      <PaneTabsPanel
        tabs={tabs.map((t) => t.id)}
        value={tab}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className={tab === "outline" ? undefined : "hidden"}>
          <FolioOutlineTab
            content={props.content}
            contentElement={props.contentElement}
            scrollToLine={props.scrollToLine}
          />
        </div>
        {props.folio?.type === "file" && (
          <div className={tab === "info" ? undefined : "hidden"}>
            <FolioInfoTab folio={props.folio} />
          </div>
        )}
        <div className={tab === "history" ? undefined : "hidden"}>
          {props.folio ? (
            <FolioHistoryTab
              folio={props.folio}
              active={tab === "history"}
              refreshedAt={props.revisionsAt}
              onReverted={props.onReverted}
            />
          ) : (
            <p className="text-muted-foreground px-3 py-4 text-center text-xs italic">
              {tr("folios.editor.inspector.history-empty")}
            </p>
          )}
        </div>
        <div className={tab === "links" ? undefined : "hidden"}>
          <FolioLinksTab
            folio={props.folio}
            active={tab === "links"}
            protectedFolio={props.protectedFolio}
            onAttachmentRenamed={props.onAttachmentRenamed}
          />
        </div>
      </PaneTabsPanel>

      {props.folio && (
        <FolioPinnedBudget folio={props.folio} content={props.content} />
      )}
    </div>
  );
};

export default FolioInspector;
