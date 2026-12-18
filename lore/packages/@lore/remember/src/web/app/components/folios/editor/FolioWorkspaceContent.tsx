import type { EditorView } from "@codemirror/view";
import {
  currentProjectAtom,
  useElementLinks,
  type MarkdownCommandId,
  markdownCommands,
  type MarkdownEditorMode,
} from "@lore/core/web";
import {
  QueryCache,
  useAlepha,
  useClient,
  useQuery,
  useStore,
} from "alepha/react";
import { type ReactElement, useRef, useState } from "react";

import type { FolioController } from "../../../../../api/controllers/FolioController.ts";
import type { FolioResource } from "../../../../../api/schemas/folioResourceSchema.ts";
import { rewriteFolioAssetReferences } from "../../../../../schemas/folioAssetReference.ts";
import { currentFolioAttachmentsAtom } from "../../../atoms/currentFolioAttachmentsAtom.ts";
import { folioModeAtom } from "../../../atoms/folioModeAtom.ts";
import FolioDocument from "./document/FolioDocument.tsx";
import FolioFindBar from "./document/FolioFindBar.tsx";
import FolioModeToolbar from "./document/FolioModeToolbar.tsx";
import { useFolioFind } from "./document/useFolioFind.ts";
import FolioInspector, {
  type FolioInspectorTab,
} from "./inspector/FolioInspector.tsx";
import FolioInspectorRail from "./inspector/FolioInspectorRail.tsx";
import { useFolioActions } from "./useFolioActions.ts";
import { useFolioAutoSave } from "./useFolioAutoSave.ts";
import { useFolioDraft } from "./useFolioDraft.ts";

export interface FolioWorkspaceContentProps {
  /**
   * `undefined` for create mode, a folio for edit mode. `FolioResource`
   * rather than `Folio`: see `FolioWorkspaceProps`'s own doc.
   */
  folio?: FolioResource;
  /**
   * Create-mode only: the directory the new folio lands in.
   */
  directoryId?: string;
  /**
   * The DOM node above the pane row that the MENUBAR portals into. Owned
   * by `FolioWorkspaceShell` because the design puts that row above the tree
   * as well as the document; see that file's comment for why a portal, and
   * not a plain move, is what gets it there.
   *
   * There is no second slot anymore: the formatting toolbar it used to
   * share this with was deleted with the editor realm that made those
   * commands possible.
   */
  chromeSlot: HTMLElement | null;
  /**
   * The inspector's open/closed state and active tab, from
   * `FolioWorkspaceShell`, in the `/folios` layout ABOVE the page that
   * remounts this component per folio. See that file's doc for why: a
   * boolean owned in here would reset on every folio-to-folio navigation.
   */
  inspectorOpen: boolean;
  /**
   * `true` when the viewport is too narrow for the inspector to hold a
   * column of its own — it floats over the document instead. Derived in
   * `useFolioPanes`, threaded down alongside `inspectorOpen` because the
   * inspector renders here.
   */
  inspectorDrawer: boolean;
  onToggleInspector: () => void;
  inspectorTab: FolioInspectorTab;
  onInspectorTabChange: (tab: FolioInspectorTab) => void;
  /**
   * The tree pane's open/closed state, from `FolioWorkspaceShell` for the
   * same reason as the inspector's; see that file's doc. `view.tree`
   * (⌘\\) needs something to toggle; the tree pane itself does not live in
   * this component's subtree (it mounts one level up), only the boolean
   * driving its visibility passes through here, into `useFolioActions`'s
   * `panes.tree`.
   */
  treeOpen: boolean;
  onToggleTree: () => void;
  /**
   * Folio ▸ New directory. From `FolioWorkspaceShell` for the same reason
   * as `treeOpen`: the tree pane, and the model that opens a freshly created
   * directory into inline rename, mount in the `/folios` layout, above the
   * page that remounts this component per folio.
   */
  onCreateDirectory: () => void;
  /**
   * Focus mode (⌘.) — hides both side panes and restores them on a second
   * press. Owned by `useFolioPanes` one level up, like every other pane
   * command, because it moves the tree as well as the inspector.
   */
  onToggleFocus: () => void;
}

/**
 * The workspace's actual content — draft buffer, `useFolioActions`, and the
 * document layout. Everything stateful about editing ONE folio lives here,
 * inside the page that remounts per folio (#Q2349), so that remount is enough
 * to reset all of it.
 *
 * Save, pin, duplicate, export, encrypt/remove-protection and delete are
 * all owned by `useFolioActions` now — this component renders the document
 * + inspector regions. The status line and Save button live in
 * `FolioMenubar`. The folio TREE pane (Task 9) is NOT one of these regions
 * it mounts in `FolioWorkspaceShell.tsx`, in the `/folios` layout, because
 * its state must survive a folio-to-folio navigation and everything in this
 * component is deliberately torn down by one. Both `treeOpen` and
 * `inspectorOpen` come from the shell for that same reason; see
 * `FolioWorkspaceContentProps`'s doc.
 */
const FolioWorkspaceContent = (
  props: FolioWorkspaceContentProps,
): ReactElement => {
  const [project] = useStore(currentProjectAtom);
  const alepha = useAlepha();
  const folioApi = useClient<FolioController>();

  const draft = useFolioDraft(props.folio);

  // Whether the route loader (or a hovered preview) seeded `QueryCache` for
  // this folio before mount. Keeps unit tests that mount this component with a
  // bare fixture prop from firing an unexpected `getByShortId`.
  const [hasCachedFolio] = useState(() =>
    Boolean(
      props.folio &&
      alepha
        .inject(QueryCache)
        .get(["folio", props.folio.projectId, props.folio.shortId]),
    ),
  );

  // Opens the inspector (if closed) and switches it to the History tab —
  // backs `history.revisions` (⌘Y). Both `inspectorOpen` and
  // `inspectorTab` come from `FolioWorkspaceShell` (see
  // `FolioWorkspaceContentProps`'s doc), so this just composes the two
  // setters already threaded down; it owns no state of its own.
  const openHistory = (): void => {
    if (!props.inspectorOpen) props.onToggleInspector();
    props.onInspectorTabChange("history");
  };

  // The document pane's DOM container, threaded to the inspector's
  // Outline tab so it can resolve a heading entry to the real `<h1…h6>`
  // element to scroll to. A callback ref (via `useState`) rather than a
  // plain `useRef` so the inspector re-renders once it's actually
  // available — a plain ref's first assignment wouldn't otherwise trigger
  // a re-render, and the Outline tab would stay stuck with `null` until
  // something else happened to re-render this component.
  const [contentElement, setContentElement] = useState<HTMLElement | null>(
    null,
  );

  // View or raw markdown. Held here, not in `FolioDocument`, because
  // `useFolioActions` below needs a toggle for the `view.mode` id (⌘E) and
  // this is where that hook is called.
  //
  // A folio WITH content opens in `"view"` — it is project memory, read far
  // more often than written. An empty one opens in `"edit"`.
  //
  // The condition is the content, not the route. Create mode is the obvious
  // empty case, but not the only one: the tree's "New folio" button creates
  // a real, empty folio through the API and navigates to it, so it arrives
  // here WITH a `props.folio` and would have opened in View mode showing a
  // blank pane — nothing to read, and no visible hint that the toggle is
  // what stands between the author and typing.
  //
  // The initializer runs once per mount, which is once per folio (this
  // page remounts on a folio switch, #Q2349), so saving a new
  // folio does not yank the author out of Edit mode mid-sentence.
  //
  // The reader's own choice wins once they have made one (#Q3653), with one
  // exception kept from the rule above: an empty folio never opens in View,
  // which would be a blank pane with nothing to read.
  const [preference, setPreference] = useStore(folioModeAtom);
  const [mode, setModeState] = useState<MarkdownEditorMode>(() => {
    const empty = !props.folio?.content?.trim();
    const chosen = preference.mode;
    if (chosen && !(empty && chosen === "view")) return chosen;
    return empty ? "edit" : "view";
  });
  const setMode = (next: MarkdownEditorMode) => {
    setModeState(next);
    setPreference({ mode: next });
  };

  // Both halves of wiki-link support: the `[[` picker's entries and the
  // rewritten markdown View mode renders. Hoisted to this component rather
  // than living in `FolioDocument` because `useFolioFind` below has to key
  // on `rendered`, not on the raw draft — see there.
  // The live CodeMirror view, handed up by `CodeMirrorEditor` on mount and
  // nulled on unmount. The menubar's formatting actions and the selection
  // popup both dispatch into it.
  const editorViewRef = useRef<EditorView | null>(null);
  // A table folio's grid registers its commands here (#E144).
  const tableCommands = useRef<{
    insertRow: () => void;
    insertColumn: () => void;
    find: () => void;
    importRows: () => void;
  } | null>(null);
  // A table and a calendar are both rows (#Q3717).
  const isTable = !!props.folio && props.folio.type !== "text";

  // The element this workspace is showing. `LoreEditor` derives its own
  // links and upload target from it; the copy computed here exists only
  // because `useFolioFind` below needs `rendered` OUTSIDE the editor. Both
  // calls hit the same `useQuery` keys, so the lookups are fetched once.
  const element = {
    kind: "folio" as const,
    projectId: project?.id ?? 0,
    projectSlug: project?.slug ?? "",
    id: props.folio?.id,
  };
  const wikiLinks = useElementLinks(
    element,
    draft.values.content,
    "title",
    true,
  );

  // Find-in-folio searches the RENDERED pane, which is why it is wired
  // here — `contentElement` above is the same DOM handle the Outline tab
  // scrolls headings within, and the only place the document's text nodes
  // are reachable from.
  //
  // ⚠️ Keyed on `wikiLinks.rendered`, NOT on `draft.values.content`. The
  // two differ, and the difference arrives LATE: `rendered` depends on the
  // project's quest list, which is fetched, so it changes once that request
  // resolves even though the raw markdown never did. MarkdownView then
  // replaces the pane's text nodes and every range this hook is holding
  // points at detached DOM — the match count silently drops to zero
  // mid-search. Keying on the raw content made that a race that passed or
  // failed on fetch timing.
  const find = useFolioFind(contentElement, wikiLinks.rendered);

  const actions = useFolioActions({
    folio: props.folio,
    directoryId: props.directoryId,
    draft,
    createDirectory: props.onCreateDirectory,
    panes: {
      tree: props.treeOpen,
      inspector: props.inspectorOpen,
      toggleTree: props.onToggleTree,
      toggleInspector: props.onToggleInspector,
      toggleFocus: props.onToggleFocus,
      openHistory,
    },
    find: { show: find.show },
    mode: {
      // Both edits too: the caret is in the editor half (#Q3653).
      editing: mode !== "view",
      // ⌘E flips View and Edit for this folio; from Both it goes to View.
      // Only a choice in the toolbar is remembered: a keystroke is a glance
      // at the other face, not a preference.
      toggle: () => setModeState(mode === "view" ? "edit" : "view"),
    },
    table: tableCommands,
    format: {
      run: (id) => {
        const view = editorViewRef.current;
        // Inert with no view — the menubar already disables these in View
        // mode, so this is the belt to that braces.
        if (!view) return;
        markdownCommands[id as MarkdownCommandId]?.(view);
      },
    },
  });

  // Background stale-while-revalidate when revisiting a cached folio (#Q4966).
  // Within `staleTime` (30 s) no request fires; past it, one background read
  // refreshes the buffer if the server has a newer `updatedAt`, never over
  // unsaved local edits.
  const latestFolio = useQuery(
    {
      key: ["folio", props.folio?.projectId, props.folio?.shortId],
      enabled:
        hasCachedFolio &&
        Boolean(props.folio) &&
        !draft.dirty &&
        !actions.saving,
      staleTime: [30, "seconds"],
      initialData: props.folio,
      handler: async () =>
        (await folioApi.getByShortId({
          params: {
            projectId: props.folio!.projectId,
            shortId: props.folio!.shortId,
          },
          query: {
            withLinks: true,
            withPath: true,
            withAttachments: true,
          },
        })) as FolioResource,
      onSuccess: (refreshed) => {
        if (!props.folio || refreshed.id !== props.folio.id) return;
        if (refreshed.metadata?.attachments) {
          alepha.store.set(
            currentFolioAttachmentsAtom,
            refreshed.metadata.attachments,
          );
        }
        if (refreshed.updatedAt !== draft.savedAt && !draft.dirty) {
          void actions.applyReverted(refreshed, false);
        }
      },
      onError: () => {},
    },
    [folioApi, props.folio?.projectId, props.folio?.shortId],
  ).data;
  const activeFolio =
    latestFolio && latestFolio.id === props.folio?.id && latestFolio.metadata
      ? latestFolio
      : props.folio;

  // Auto-save. Disabled in create mode (a folio should not spring into
  // existence on the first keystroke) and while a protected folio is
  // locked (the draft is ciphertext this session cannot re-encrypt).
  useFolioAutoSave({
    enabled: !!props.folio && !actions.locked,
    dirty: draft.dirty,
    values: draft.values,
    saving: actions.saving,
    save: () => actions.handlers["folio.save"](),
  });

  return (
    <div className="bg-background flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* `relative` is the containing block for the inspector's drawer
          form below — without it the drawer would position itself against
          the viewport instead of the pane row. */}
      <div className="relative flex min-h-0 flex-1">
        {/* The tree pane mounts in `FolioWorkspaceShell.tsx`, in the
            `/folios` layout, not here. See that file's doc for why. */}
        {/* The find bar is a sibling of the scroll container, not a child
            of it: an `absolute` element inside a scrolling box scrolls away
            with the text it is searching. */}
        <div className="relative flex min-w-0 flex-1 flex-col">
          {/* The mode lives in a toolbar row above the document (#Q3653),
              where a lone pencil used to float over its corner. Outside the
              scroll container, so it stays put while the text scrolls. A
              table has no Markdown face to switch to (#E144). */}
          {!isTable && (
            <FolioModeToolbar
              mode={mode}
              onChange={setMode}
              disabled={actions.locked}
            />
          )}
          {/* A table scrolls inside its own grid (#Q3716), so the pane
              hands it its full height instead of scrolling it. */}
          <div
            ref={setContentElement}
            className={
              isTable
                ? "min-h-0 min-w-0 flex-1 overflow-hidden"
                : "min-w-0 flex-1 overflow-y-auto"
            }
          >
            {/* No width cap and no padding here anymore: the summary field
                and the rule under it run edge to edge, and only the BODY is
                held to the prose measure. `FolioDocument` applies both per
                section — a single wrapper at this level cannot, since it
                would have to be two different widths at once. */}
            <div className={isTable ? "flex h-full flex-col" : "flex flex-col"}>
              <FolioDocument
                folio={props.folio}
                directoryId={props.directoryId}
                draft={draft}
                actions={actions}
                chromeSlot={props.chromeSlot}
                mode={mode}
                element={element}
                rendered={wikiLinks.rendered}
                imageUpload={!actions.actionState.isProtected}
                onEditorViewReady={(v) => {
                  editorViewRef.current = v;
                }}
                onTableCommands={(commands) => {
                  tableCommands.current = commands;
                }}
              />
            </div>
          </div>

          <FolioFindBar find={find} />
        </div>
        {!props.inspectorOpen && (
          <FolioInspectorRail onExpand={props.onToggleInspector} />
        )}
        {props.inspectorOpen && (
          // Below 1280px the inspector floats over the document instead of
          // taking a third column — at that width three columns leave the
          // text ~460px, too narrow to write in. `bg-background` matches the
          // document pane it covers; without it the drawer is transparent.
          <div
            className={
              props.inspectorDrawer
                ? "bg-background absolute top-0 right-0 bottom-0 z-20 flex shadow-lg"
                : "contents"
            }
          >
            <FolioInspector
              folio={activeFolio}
              content={draft.values.content}
              tab={props.inspectorTab}
              onTabChange={props.onInspectorTabChange}
              onCollapse={props.onToggleInspector}
              onReverted={actions.applyReverted}
              onAttachmentRenamed={(from, to) =>
                draft.form.input.content.set(
                  rewriteFolioAssetReferences(
                    draft.getLiveValues().content,
                    from,
                    to,
                  ),
                )
              }
              contentElement={contentElement}
              protectedFolio={actions.actionState.isProtected}
              revisionsAt={draft.revisionsAt}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default FolioWorkspaceContent;
