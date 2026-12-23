import { Sheet, SheetContent, SheetTitle, useIsMobile } from "@alepha/ui";
import type { EditorView } from "@codemirror/view";
import {
  currentProjectAtom,
  useElementLinks,
  type MarkdownCommandId,
  type MarkdownEditorControls,
  markdownCommands,
  type MarkdownEditorMode,
} from "@lore/core/web";
import { QueryCache, useAlepha, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { type ReactElement, useEffect, useRef, useState } from "react";

import type { FolioController } from "../../../../../api/controllers/FolioController.ts";
import type { FolioResource } from "../../../../../api/schemas/folioResourceSchema.ts";
import { isRowsFolio } from "../../../../../api/schemas/folioTypeSchema.ts";
import { rewriteFolioAssetReferences } from "../../../../../schemas/folioAssetReference.ts";
import { folioSourceAtom } from "../../../atoms/folioSourceAtom.ts";
import { projectDirectoriesAtom } from "../../../atoms/projectDirectoriesAtom.ts";
import FolioDocument from "./document/FolioDocument.tsx";
import FolioFindBar from "./document/FolioFindBar.tsx";
import { useFolioFind } from "./document/useFolioFind.ts";
import FolioSaveStatus from "./FolioSaveStatus.tsx";
import type { FolioWorkspaceShellValue } from "./FolioWorkspaceShellContext.ts";
import FolioHeader from "./header/FolioHeader.tsx";
import FolioMoreMenu from "./header/FolioMoreMenu.tsx";
import { directoryTrail } from "./header/folioPath.ts";
import FolioPathButton from "./header/FolioPathButton.tsx";
import FolioSaveButton from "./header/FolioSaveButton.tsx";
import FolioInspector, {
  type FolioInspectorTab,
} from "./inspector/FolioInspector.tsx";
import FolioPhoneBack from "./phone/FolioPhoneBack.tsx";
import FolioPhoneBar from "./phone/FolioPhoneBar.tsx";
import FolioPhoneFormatBar from "./phone/FolioPhoneFormatBar.tsx";
import FolioPhoneTabs from "./phone/FolioPhoneTabs.tsx";
import { useKeyboardInset } from "./phone/useKeyboardInset.ts";
import { useTextFocused } from "./phone/useTextFocused.ts";
import { useFolioActions } from "./useFolioActions.ts";
import { useFolioAutoSave } from "./useFolioAutoSave.ts";
import { useFolioChangeTint } from "./useFolioChangeTint.ts";
import { useFolioDraft } from "./useFolioDraft.ts";
import { useFolioLiveRefresh } from "./useFolioLiveRefresh.ts";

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
   * New ▸ Directory. From `FolioWorkspaceShell` for the same reason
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
  /**
   * Hands this document's own encrypt to the tree's right-click menu. From
   * `FolioWorkspaceShell`; see `FolioWorkspaceShellValue.publishEncrypt`.
   */
  publishEncrypt: FolioWorkspaceShellValue["publishEncrypt"];
}

/**
 * The workspace's actual content — draft buffer, `useFolioActions`, and the
 * document layout. Everything stateful about editing ONE folio lives here,
 * inside the page that remounts per folio (#Q2349), so that remount is enough
 * to reset all of it.
 *
 * Save, pin, duplicate, export, encrypt/remove-protection and delete are
 * all owned by `useFolioActions` now; this component renders the document
 * column (its header, then the body) and the inspector. The folio TREE pane
 * is NOT one of these regions: it mounts in `FolioWorkspaceShell.tsx`, in the `/folios` layout, because
 * its state must survive a folio-to-folio navigation and everything in this
 * component is deliberately torn down by one. Both `treeOpen` and
 * `inspectorOpen` come from the shell for that same reason; see
 * `FolioWorkspaceContentProps`'s doc.
 */
const FolioWorkspaceContent = (
  props: FolioWorkspaceContentProps,
): ReactElement => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const [directories] = useStore(projectDirectoriesAtom);
  const alepha = useAlepha();
  const router = useRouter();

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
  //
  // On a phone the inspector is a sheet of its own, closed on every folio:
  // the pane's stored preference would open it over the text.
  const phone = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const openSheet = (tab: FolioInspectorTab): void => {
    props.onInspectorTabChange(tab);
    setSheetOpen(true);
  };
  const openHistory = (): void => {
    if (phone) {
      openSheet("history");
      return;
    }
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

  // A text is edited where it is read (#Q5965): drawn, with the markdown of
  // the cursor's line. ⌘E shows the raw source instead, and is remembered.
  // A reader who cannot write gets the rendered text.
  //
  // Held here, not in `FolioDocument`, because `useFolioActions` below needs
  // the toggle.
  const canWrite = useClient<FolioController>().update.can();
  const [source, setSource] = useStore(folioSourceAtom);
  const mode: MarkdownEditorMode = source.on
    ? "edit"
    : canWrite
      ? "live"
      : "view";

  // Both halves of wiki-link support: the `[[` picker's entries and the
  // rewritten markdown View mode renders. Hoisted to this component rather
  // than living in `FolioDocument` because `useFolioFind` below has to key
  // on `rendered`, not on the raw draft — see there.
  // The live CodeMirror view, handed up by `CodeMirrorEditor` on mount and
  // nulled on unmount. The menu's formatting actions and the selection
  // popup both dispatch into it.
  const editorViewRef = useRef<EditorView | null>(null);
  const editorControlsRef = useRef<MarkdownEditorControls | undefined>(
    undefined,
  );
  // A table folio's grid registers its commands here (#E144).
  const tableCommands = useRef<{
    insertRow: () => void;
    insertColumn: () => void;
    find: () => void;
    importRows: () => void;
  } | null>(null);
  // A table and a calendar are both rows (#Q3717).
  const isTable = isRowsFolio(props.folio?.type);
  const isFile = props.folio?.type === "file";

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
    find: {
      // The editor draws only the lines on screen, so its own search is the
      // one that sees the whole text.
      show: () => {
        if (editorControlsRef.current) editorControlsRef.current.search();
        else find.show();
      },
    },
    mode: {
      editing: mode !== "view" && canWrite,
      toggle: () => setSource({ on: !source.on }),
    },
    phone,
    table: tableCommands,
    format: {
      run: (id) => {
        const view = editorViewRef.current;
        // Inert with no view: the menu does not list these in View mode.
        if (!view) return;
        markdownCommands[id as MarkdownCommandId]?.(view);
      },
    },
  });

  // The tree cannot encrypt the folio open here: this editor would not know,
  // and its next save would undo it. So the tree's menu runs this action
  // instead, while there is something to encrypt.
  const encryptRef = useRef(actions.handlers["folio.encrypt"]);
  encryptRef.current = actions.handlers["folio.encrypt"];
  const encryptableId =
    canWrite && !isTable && !isFile && !actions.actionState.isProtected
      ? props.folio?.id
      : undefined;
  const { publishEncrypt } = props;
  useEffect(() => {
    if (!encryptableId) return;
    return publishEncrypt({
      folioId: encryptableId,
      start: () => void encryptRef.current(),
    });
  }, [encryptableId, publishEncrypt]);

  const tintChanges = useFolioChangeTint(contentElement);
  const activeFolio = useFolioLiveRefresh({
    folio: props.folio,
    cached: hasCachedFolio,
    draft,
    saving: actions.saving,
    isProtected: actions.actionState.isProtected,
    apply: (refreshed) => {
      tintChanges();
      void actions.applyReverted(refreshed, false);
    },
  });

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

  const scrollToLine = (line: number): boolean => {
    editorControlsRef.current?.scrollToLine(line);
    return editorControlsRef.current !== undefined;
  };

  const directoryId = actions.directoryId ?? props.directoryId;
  const trail = directoryTrail(directories, directoryId);

  const textFocused = useTextFocused(contentElement);
  const formatting = phone && textFocused && mode !== "view" && canWrite;
  const keyboardInset = useKeyboardInset(phone);

  const pathButton = (
    <FolioPathButton
      projectSlug={project?.slug ?? ""}
      directories={
        trail.length > 0 || !directoryId
          ? trail
          : (activeFolio?.metadata?.path ?? [])
      }
      title={
        draft.values.title.trim() || tr("folios.editor.tree.untitled-folio")
      }
      shortId={props.folio?.shortId}
    />
  );
  const saveStatus = activeFolio && (
    <FolioSaveStatus
      dirty={draft.dirty}
      saving={actions.saving}
      lastWrite={activeFolio.metadata?.lastWrite}
      savedHere={
        draft.savedAt !== undefined && draft.savedAt > activeFolio.updatedAt
      }
      onOpenHistory={openHistory}
    />
  );
  const foliosPath = router.path("projectFolios", {
    params: { projectSlug: project?.slug ?? "" },
  });
  const parent = trail.at(-1);

  const inspector = (
    <FolioInspector
      folio={activeFolio}
      content={draft.values.content}
      tab={props.inspectorTab}
      onTabChange={props.onInspectorTabChange}
      sheet={phone}
      onCollapse={phone ? () => setSheetOpen(false) : props.onToggleInspector}
      onReverted={actions.applyReverted}
      onAttachmentRenamed={(from, to) =>
        draft.form.input.content.set(
          rewriteFolioAssetReferences(draft.getLiveValues().content, from, to),
        )
      }
      contentElement={contentElement}
      scrollToLine={(line) => {
        // The sheet covers what it is asked to show.
        setSheetOpen(false);
        return scrollToLine(line);
      }}
      protectedFolio={actions.actionState.isProtected}
      revisionsAt={draft.revisionsAt}
    />
  );

  return (
    // The keyboard's height is taken off the bottom, so the format bar and
    // the line being written both stay above it.
    <div
      className="bg-background flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      style={keyboardInset ? { paddingBottom: keyboardInset } : undefined}
    >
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
          {phone ? (
            <FolioPhoneBar
              leading={
                <FolioPhoneBack
                  href={
                    parent ? `${foliosPath}?dir=${parent.shortId}` : foliosPath
                  }
                />
              }
              actions={
                <>
                  <FolioSaveButton
                    handlers={actions.handlers}
                    state={actions.actionState}
                    saving={actions.saving}
                    dirty={draft.dirty}
                  />
                  <FolioMoreMenu
                    handlers={actions.handlers}
                    state={actions.actionState}
                    mode={mode}
                  />
                </>
              }
            >
              {pathButton}
            </FolioPhoneBar>
          ) : (
            <FolioHeader
              handlers={actions.handlers}
              state={actions.actionState}
              mode={mode}
              saving={actions.saving}
              dirty={draft.dirty}
              treeOpen={props.treeOpen}
              onToggleTree={props.onToggleTree}
              inspectorOpen={props.inspectorOpen}
              onToggleInspector={props.onToggleInspector}
              actions={saveStatus}
            >
              {pathButton}
            </FolioHeader>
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
            <div
              className={
                isTable || isFile ? "flex h-full flex-col" : "flex flex-col"
              }
            >
              <FolioDocument
                folio={props.folio}
                directoryId={props.directoryId}
                draft={draft}
                actions={actions}
                mode={mode}
                element={element}
                rendered={wikiLinks.rendered}
                imageUpload={!actions.actionState.isProtected}
                status={phone ? saveStatus : undefined}
                onEditorViewReady={(view, controls) => {
                  editorViewRef.current = view;
                  editorControlsRef.current = controls;
                }}
                onTableCommands={(commands) => {
                  tableCommands.current = commands;
                }}
              />
            </div>
          </div>

          <FolioFindBar find={find} />

          {formatting ? (
            <FolioPhoneFormatBar
              onFormat={(id) => void actions.handlers[id]()}
              onLink={() =>
                editorControlsRef.current?.insertAndComplete("[[#F")
              }
              onFile={
                props.folio && !actions.actionState.isProtected
                  ? async (file) => editorControlsRef.current?.addFile(file)
                  : undefined
              }
              onDone={() => editorViewRef.current?.contentDOM.blur()}
            />
          ) : (
            phone && (
              <FolioPhoneTabs type={props.folio?.type} onOpen={openSheet} />
            )
          )}
        </div>
        {phone ? (
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetContent
              side="bottom"
              showCloseButton={false}
              className="gap-0 overflow-hidden rounded-t-2xl data-[side=bottom]:h-[64svh]"
            >
              <SheetTitle className="sr-only">
                {tr("folios.editor.action.toggle-inspector")}
              </SheetTitle>
              {inspector}
            </SheetContent>
          </Sheet>
        ) : (
          props.inspectorOpen && (
            // Below 1280px the inspector floats over the document instead of
            // taking a third column: at that width three columns leave the
            // text ~460px, too narrow to write in. `bg-background` matches
            // the document pane it covers; without it the drawer is
            // transparent.
            <div
              className={
                props.inspectorDrawer
                  ? "bg-background absolute top-0 right-0 bottom-0 z-20 flex shadow-lg"
                  : "contents"
              }
            >
              {inspector}
            </div>
          )
        )}
      </div>
    </div>
  );
};

export default FolioWorkspaceContent;
