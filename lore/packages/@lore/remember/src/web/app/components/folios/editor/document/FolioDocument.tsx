import type { EditorView } from "@codemirror/view";
import {
  currentProjectAtom,
  type ElementRef,
  LoreEditor,
  WikiLinkHoverProvider,
  type MarkdownEditorControls,
  type MarkdownEditorMode,
  parseTypedReference,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  lazy,
  type ReactElement,
  type ReactNode,
  Suspense,
  useCallback,
  useMemo,
} from "react";

import type { FolioResource as Folio } from "../../../../../../api/schemas/folioResourceSchema.ts";
import { isRowsFolio } from "../../../../../../api/schemas/folioTypeSchema.ts";
import { currentFolioAttachmentsAtom } from "../../../../atoms/currentFolioAttachmentsAtom.ts";
import { folioTextSizeAtom } from "../../../../atoms/folioTextSizeAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import FolioPassphraseDialog from "../../FolioPassphraseDialog.tsx";
import { useFolioShortcuts } from "../header/useFolioShortcuts.ts";
import type { UseFolioActionsResult } from "../useFolioActions.ts";
import type { FolioDraft } from "../useFolioDraft.ts";
import FolioFileDocument from "./FolioFileDocument.tsx";
import FolioLockedPanel from "./FolioLockedPanel.tsx";
import FolioMoveDialog from "./FolioMoveDialog.tsx";
import FolioSummaryDialog from "./FolioSummaryDialog.tsx";
import FolioTableEmbed from "./FolioTableEmbed.tsx";
import FolioTitle from "./FolioTitle.tsx";
import { useFolioSlashItems } from "./useFolioSlashItems.ts";

/**
 * The grid, a lazy chunk (#E144): a text folio never loads it.
 */
const FolioTableDocument = lazy(
  () => import("../table/FolioTableDocument.tsx"),
);

/**
 * Folio ▸ Add to dashboard… (#Q3520), loaded when it opens.
 */
const FolioAddToDashboardDialog = lazy(
  () => import("../../dashboard/FolioAddToDashboardDialog.tsx"),
);

/**
 * Folio ▸ Recently deleted… (#Q3698), loaded when it opens.
 */
const FolioRecentlyDeletedDialog = lazy(
  () => import("./FolioRecentlyDeletedDialog.tsx"),
);

export interface FolioDocumentProps {
  /**
   * `undefined` → create mode.
   */
  folio?: Folio;
  /**
   * Create-mode only: the directory the new folio will land in (carried
   * from `FolioCreatePage`'s `?dir=` resolution). Read only when `folio` is
   * unset — an existing folio's real `directoryId` always wins once it
   * exists. It is what the Move dialog opens on, so that creating a folio
   * from inside a directory (via "+ Create → New folio") and then moving it
   * starts from where the folio is about to land, not from the project root.
   */
  directoryId?: string;
  draft: FolioDraft;
  actions: UseFolioActionsResult;
  /**
   * Which face the body shows. Owned by `FolioWorkspaceContent` because
   * `useFolioActions` needs a toggle for `view.mode` (⌘E) and that is where
   * the hook is called.
   */
  mode: MarkdownEditorMode;
  /**
   * The `[[` picker's entries and the rewritten markdown View mode shows.
   * Computed one level up because find-in-folio has to key on the rendered
   * string — see `FolioWorkspaceContent`.
   */
  element: ElementRef;
  /**
   * The rewritten markdown, computed by the workspace because
   * `useFolioFind` needs it too. `LoreEditor` would derive the same value
   * on its own; it is passed so both halves of the pane search and render
   * the identical string.
   */
  rendered: string;
  /**
   * `false` for a protected folio — see `LoreEditor.imageUpload`.
   */
  imageUpload?: boolean;
  /**
   * What stands under the title: on a phone, whose bar has no room for it,
   * who changed the folio last.
   */
  status?: ReactNode;
  /**
   * Receives the live CodeMirror view so the workspace can dispatch
   * formatting commands into it. `null` on unmount.
   */
  onEditorViewReady?: (
    view: EditorView | null,
    controls?: MarkdownEditorControls,
  ) => void;
  /**
   * Receives a table folio's grid commands (Insert ▸ Row / Column, find).
   */
  onTableCommands?: (
    commands: {
      insertRow: () => void;
      insertColumn: () => void;
      find: () => void;
      importRows: () => void;
    } | null,
  ) => void;
}

/**
 * The document column: the title, then the body. Body is either the
 * `MarkdownEditor` (drawn live or raw, per `props.mode`) or, for a
 * protected-and-still-locked folio, `FolioLockedPanel` in its place.
 *
 * `useFolioShortcuts` is called HERE and not by the header: this component
 * never unmounts while a folio is open, so every `availableWhenLocked`
 * action keeps its key on a locked folio.
 */
const FolioDocument = (props: FolioDocumentProps): ReactElement => {
  const { tr } = useI18n();
  const [attachments] = useStore(currentFolioAttachmentsAtom);
  const [project] = useStore(currentProjectAtom);
  const [textSize] = useStore(folioTextSizeAtom);

  useFolioShortcuts(props.actions.handlers, props.actions.actionState);

  const values = props.draft.values;
  const readOnly = props.actions.actionState.readOnly === true;
  const slashItems = useFolioSlashItems();
  const [folios] = useStore(userFoliosAtom);
  const renderEmbed = useCallback(
    (token: string) => {
      const typed = parseTypedReference(token);
      if (!project || typed?.kind !== "folio") return undefined;
      const folio = folios.find((entry) => entry.shortId === typed.id);
      if (!folio || !isRowsFolio(folio.type)) return undefined;
      return (
        <FolioTableEmbed
          projectId={project.id}
          projectSlug={project.slug}
          folio={folio}
        />
      );
    },
    [folios, project],
  );
  const title = (
    <>
      <FolioTitle
        value={values.title}
        onChange={
          readOnly || props.actions.locked
            ? undefined
            : (next) => props.draft.form.input.title.set(next)
        }
      />
      {props.status && <div className="-mt-4 mb-4 -ml-2">{props.status}</div>}
    </>
  );

  // The hover card resolves a attachment preview from a precomputed list rather
  // than a fetch, so it needs the same rows the resolver got.
  const hoverAttachments = useMemo(
    () =>
      attachments.map((b) => ({
        fileId: b.id,
        shortId: b.shortId,
        name: b.name,
      })),
    [attachments],
  );

  // `props.actions.directoryId` (LIVE — moved by `confirmMove`'s own
  // success), NOT `props.folio?.directoryId`. The latter is the
  // route-loader snapshot, so after a successful in-session move the Move
  // dialog would reopen on the OLD directory until a full reload. In create
  // mode `props.actions.directoryId` is always `undefined` (no folio yet),
  // so this falls through to the create-mode target directory.
  const directoryId = props.actions.directoryId ?? props.directoryId;

  return (
    // `data-slot` is what `FolioTitle` scopes its Enter-moves-to-body
    // lookup to — the tree and the inspector carry `contenteditable` nodes
    // of their own, so a document-wide query would land in the wrong one.
    //
    // `data-text-size` is the reading size, and it goes HERE rather than on
    // either face: `main.css` resolves it to `--folio-text-size`, which the
    // one rule under this slot applies to the rendered body and the editor
    // together. The header's menu writes the same atom.
    <div
      data-slot="folio-document"
      data-text-size={textSize.level}
      className={
        props.folio && props.folio.type !== "text"
          ? "flex h-full min-h-0 flex-col gap-0"
          : "flex flex-col gap-0"
      }
    >
      {/* BODY — the only part still held to the 812px prose measure. This
          wrapper used to live in `FolioWorkspaceContent` and enclose the
          header and the rule as well, which is what kept all three the same
          width. */}
      {props.folio && isRowsFolio(props.folio.type) ? (
        // A table is its grid (#E144), wider than the prose measure: a
        // table reads by columns, and several need the room.
        <Suspense fallback={null}>
          <FolioTableDocument
            folioId={props.folio.id}
            calendar={props.folio.type === "calendar"}
            readOnly={props.actions.actionState.readOnly === true}
            onCommands={props.onTableCommands}
            title={title}
          />
        </Suspense>
      ) : props.folio?.type === "file" ? (
        props.folio.metadata?.file && (
          <div className="min-h-0 flex-1">
            <FolioFileDocument file={props.folio.metadata.file} />
          </div>
        )
      ) : (
        <div className="mx-auto w-full max-w-[812px] px-5 py-6 md:px-8 md:py-10">
          {title}
          {props.actions.locked ? (
            <FolioLockedPanel
              onUnlock={props.actions.unlock}
              onDelete={() => props.actions.handlers["folio.delete"]()}
            />
          ) : (
            // Same hover card the reader gets: the provider delegates over the
            // anchors in the text, whether `MarkdownView` or the live editor
            // drew them. The raw source has none.
            <WikiLinkHoverProvider
              projectId={project?.id ?? 0}
              projectSlug={project?.slug ?? ""}
              attachments={hoverAttachments}
            >
              <LoreEditor
                element={props.element}
                // `"document"` is what turns on the line-number gutter and the
                // taller default: a folio body is long enough for "the table
                // around line 40" to be a usable coordinate. The quest and
                // epic description fields are `"field"` and get neither.
                variant="document"
                bare
                value={values.content}
                onChange={(v) => props.draft.form.input.content.set(v)}
                placeholder={tr("folios.content-placeholder")}
                imageUpload={props.imageUpload}
                uploadAnyFile
                // CONTROLLED: ⌘E owns the mode here, so the editor must not
                // render its own toggle or hold its own state.
                mode={props.mode}
                readOnly={readOnly}
                renderEmbed={renderEmbed}
                slashItems={slashItems}
                onViewReady={props.onEditorViewReady}
              />
            </WikiLinkHoverProvider>
          )}
        </div>
      )}

      {/* Folio ▸ Edit summary… (#Q3704): the draft's summary, saved by
          auto-save like every other field of the folio. */}
      {props.actions.summaryOpen && (
        <FolioSummaryDialog
          open
          value={values.summary}
          unavailable={props.actions.actionState.isProtected}
          onSave={(summary) => props.draft.form.input.summary.set(summary)}
          onOpenChange={(open) => {
            if (!open) props.actions.closeSummary();
          }}
        />
      )}

      {props.actions.recentlyDeletedOpen && (
        <Suspense fallback={null}>
          <FolioRecentlyDeletedDialog
            open
            readOnly={props.actions.actionState.readOnly === true}
            onOpenChange={(open) => {
              if (!open) props.actions.closeRecentlyDeleted();
            }}
          />
        </Suspense>
      )}

      {props.folio && props.actions.addToDashboardOpen && (
        <Suspense fallback={null}>
          <FolioAddToDashboardDialog
            open
            onOpenChange={(open) => {
              if (!open) props.actions.closeAddToDashboard();
            }}
            folio={{
              shortId: props.folio.shortId,
              title: props.draft.values.title || props.folio.title,
            }}
          />
        </Suspense>
      )}

      <FolioMoveDialog
        open={props.actions.moveDialogOpen}
        folioTitle={values.title.trim() || tr("folios.title-placeholder")}
        currentDirectoryId={directoryId}
        onCancel={props.actions.closeMoveDialog}
        onConfirm={props.actions.confirmMove}
      />

      <FolioPassphraseDialog
        open={props.actions.encryptDialogOpen}
        onOpenChange={(open) => {
          if (!open) props.actions.closeEncryptDialog();
        }}
        title={tr("folios.protected.encrypt-title")}
        description={tr("folios.protected.encrypt-description")}
        submitLabel={tr("folios.protected.encrypt")}
        requireConfirm
        onSubmit={props.actions.confirmEncrypt}
      />
    </div>
  );
};

export default FolioDocument;
