import {
  TimeAgo,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useDialog,
  cn,
} from "@alepha/ui";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  ChevronRight,
  Clock,
  FilePlus2,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Type,
} from "lucide-react";
import { type ReactElement, useRef, useState, lazy, Suspense } from "react";

import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import type { FolioRevision } from "../../../../../../api/entities/folioRevisions.ts";
import type { FolioResource as Folio } from "../../../../../../api/schemas/folioResourceSchema.ts";
import { useFolioWriter } from "../../useFolioWriter.ts";
import FolioHistoryActionLabel from "./FolioHistoryActionLabel.tsx";
import FolioHistoryRevisionSummary from "./FolioHistoryRevisionSummary.tsx";

/**
 * What `listHistory` actually returns, which is the revision row PLUS the
 * resolved author and the per-revision line/word numbers.
 *
 * Derived from the action rather than written out, so adding a field to
 * that response schema cannot leave this drifting behind it - the
 * silent-serialisation trap in AGENTS.md cuts both ways, and a hand-copied
 * interface here would compile happily while missing whatever was added.
 */
export type HistoryRevision = Awaited<
  ReturnType<FolioController["listHistory"]>
>[number];

/**
 * A table revision's read-only grid (#Q3516), a lazy chunk: a text folio's
 * history never loads it.
 */
const FolioTableRevisionView = lazy(
  () => import("../table/FolioTableRevisionView.tsx"),
);

export interface FolioHistoryTabProps {
  folio: Folio;
  /**
   * Changes whenever a save completes elsewhere in the workspace (the
   * chrome row's Save button, an unlock, an encrypt/remove-protection
   * transition) — `useFolioDraft`'s `savedAt`, threaded down through
   * `FolioInspector`. Included in the fetch effect's deps so THIS
   * component re-fetches after a save it didn't itself trigger, not just
   * on mount. Without it, `props.folio` (the route-loader snapshot,
   * frozen for the mount's lifetime, same premise as everywhere else in
   * this workspace) never changes identity on a same-folio save, so the
   * revision list — and the count `FolioMetaBar` reads — would silently
   * go stale the moment the user typed and hit Save while sitting on a
   * different inspector tab. Found live while verifying this task.
   */
  refreshedAt?: string;
  /**
   * Whether the History tab is the one the inspector is currently
   * showing. This component stays mounted on every tab (see
   * `FolioInspector`), so without this flag its fetch effect ran on every
   * folio open — a whole `listHistory` round-trip, returning up to ten
   * FULL content snapshots, to render a panel the user was not looking
   * at. Nothing outside this tab reads the revision list, so nothing needs
   * the rows until the user actually opens it.
   *
   * It gates the MOUNT fetch only. A `refreshedAt` that has moved since
   * mount means a save landed, which may have appended a revision, so that
   * fetch still runs on a tab the user never opened — the list has to be
   * current the moment the tab is revealed, and revealing it is not itself
   * a state change this component can see. What this drops is the request
   * per folio OPENED, which is the one that was never worth making; the
   * request per folio SAVED is unchanged from before.
   */
  active: boolean;
  /**
   * Fired after a successful revert — the caller (`useFolioActions`'s
   * `applyReverted`) re-syncs the draft buffer and the shared atoms, since
   * the server-reverted row does not otherwise reach this component's own
   * `props.folio` (a route-loader snapshot, frozen for the mount's
   * lifetime — same premise as everywhere else in this workspace).
   *
   * Typed `Promise<void>`, not `void` — the revert action below `await`s
   * it, and that `await` is load-bearing (it's what keeps the action busy
   * until the baseline update lands, not just the network call). A `void` signature would let a future edit drop the `await`
   * with nothing catching it — structural typing wouldn't complain.
   */
  onReverted: (folio: Folio) => Promise<void>;
}

const actionIcon = (action: FolioRevision["action"]) => {
  switch (action) {
    case "create":
      return <FilePlus2 className="size-4" />;
    case "edit":
      return <Pencil className="size-4" />;
    case "rename":
      return <Type className="size-4" />;
    case "revert":
      return <RotateCcw className="size-4" />;
  }
};

/**
 * The History tab: revision list, ported wholesale from the deleted
 * `FolioHistoryPanel.tsx` (its `listHistory` / `revertHistory` /
 * `pinHistory` calls, expand-on-click rows, and the `grid-rows-[0fr]` →
 * `[1fr]` collapse animation are all unchanged — only the surrounding
 * chrome is restyled for the inspector).
 *
 * A revision a bot wrote names the bot (#E251), and one an agent wrote names
 * the agent, each with who it worked for (#Q5960): all of them authenticate
 * as the same member, so it is `bot` and `source`, not `byUserId`, that tell
 * them apart.
 */
const FolioHistoryTab = (props: FolioHistoryTabProps): ReactElement => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const folioApi = useClient<FolioController>();
  const writer = useFolioWriter();
  const canWrite = folioApi.update.can();

  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Whether this tab has ever been shown. Once it has, the list stays
  // wanted: a plain switch away and back does not re-fetch anything, since
  // the query only re-reads when its key moves. Set during render, on the
  // edge, rather than from an effect.
  const [everActive, setEverActive] = useState(props.active);
  if (props.active && !everActive) {
    setEverActive(true);
  }
  // What `refreshedAt` was when this folio opened. A value different from
  // it means a save has landed since, which may have appended a revision
  // — the one case where the list is worth fetching for a tab the user
  // has not opened, because the meta bar's count would otherwise be
  // wrong. See `props.active`.
  const openedAtRef = useRef(props.refreshedAt);
  const savedSinceOpen = props.refreshedAt !== openedAtRef.current;

  /**
   * The revisions, a `useQuery` keyed on the folio and on `refreshedAt`
   * (#E59, #Q2331), so a save elsewhere in the workspace moves the key and
   * the list re-reads, and a revert or a pin invalidates it by prefix.
   *
   * The answer carries the folio it was read for: `keepPreviousData` holds
   * the list on screen through the re-read a save causes, and must never
   * show one folio's history under the next.
   *
   * Quiet on failure, as before: a failed load leaves the tab rendering
   * nothing rather than claiming the folio has no history, and the read
   * can run for a tab the user has not opened, where a toast would be about
   * nothing on screen.
   */
  const historyQuery = useQuery(
    {
      key: ["folio-history", props.folio.id, props.refreshedAt ?? ""],
      enabled: everActive || savedSinceOpen,
      keepPreviousData: true,
      handler: async () => ({
        folioId: props.folio.id,
        rows: await folioApi.listHistory({ params: { id: props.folio.id } }),
      }),
      onError: () => {},
    },
    [folioApi, props.folio.id, props.refreshedAt],
  );
  // Whether the first fetch has come back. "Not fetched yet" and "fetched,
  // and there are none" render differently: since the fetch is deferred to
  // the first time this tab is shown (see `props.active`), an empty list is
  // the state EVERY folio starts in, and rendering the empty copy for it
  // would flash "no history yet" over a folio that has ten revisions, every
  // time the user opens the tab.
  const loaded = historyQuery.data?.folioId === props.folio.id;
  const revisions: HistoryRevision[] = loaded
    ? (historyQuery.data?.rows ?? [])
    : [];

  // The two writes, as `useAction`s: a refusal is the server's sentence,
  // toasted by the root `ActionErrorToaster`, where both used to be
  // unhandled rejections.
  const revertAction = useAction<[revisionId: string], void>(
    {
      handler: async (_ctx, revisionId) => {
        const confirmed = await dialog.confirm({
          title: tr("folios.history.revert-confirm-title"),
          description: tr("folios.history.revert-confirm-body"),
        });
        if (!confirmed) return;
        const updated = await folioApi.revertHistory({
          params: { id: props.folio.id, revisionId },
        });
        // No invalidation here (unlike the pin below, which still needs
        // one). `onReverted` (`useFolioActions.applyReverted`) always
        // re-baselines `useFolioDraft.savedAt` on a successful revert -
        // even when the folio is protected and still locked, see that
        // function's own doc - and `savedAt` is threaded down as
        // `props.refreshedAt`, which is part of the query's key above, so
        // the list re-reads on its own. Awaited, so the action stays busy
        // until the baseline update lands, not just the network call.
        await props.onReverted(updated as Folio);
      },
    },
    [folioApi, props.folio.id, props.onReverted, dialog, tr],
  );

  const pinAction = useAction<
    [revision: Pick<FolioRevision, "id" | "pinned">],
    void
  >(
    {
      handler: async (_ctx, revision) => {
        await folioApi.pinHistory({
          params: { id: props.folio.id, revisionId: revision.id },
          body: { pinned: !revision.pinned },
        });
      },
      invalidates: [["folio-history", props.folio.id]],
    },
    [folioApi, props.folio.id],
  );

  // One flag for the tab: a revert and a pin never run over each other.
  const busy = revertAction.loading || pinAction.loading;

  if (!loaded) return <div className="px-3 py-4" />;

  if (revisions.length === 0) {
    return (
      <p className="text-muted-foreground px-3 py-4 text-center text-xs italic">
        {tr("folios.editor.inspector.history-empty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="divide-border flex flex-col divide-y">
        {revisions.map((revision, index) => {
          const isExpanded = expandedId === revision.id;
          // The comparison against the next-older revision happens on the
          // SERVER now - `listHistory` returns the line and word deltas
          // already computed, so nothing here needs the neighbouring row.
          const isNewest = index === 0;
          const toggle = () => setExpandedId(isExpanded ? null : revision.id);
          return (
            <div key={revision.id}>
              <div
                role="button"
                tabIndex={0}
                onClick={toggle}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggle();
                  }
                }}
                className="hover:bg-hover flex items-center gap-2 px-3 py-2.5 transition-colors select-none"
              >
                <span className="text-muted-foreground flex size-4 shrink-0 items-center justify-center">
                  {actionIcon(revision.action)}
                </span>
                <div className="ml-1 flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm leading-tight font-medium">
                    <FolioHistoryActionLabel action={revision.action} />
                  </span>
                  <span className="text-muted-foreground folio-mono flex items-center gap-1 text-[11px] leading-tight">
                    <Clock className="size-3 shrink-0" />
                    <TimeAgo value={revision.at} />
                    <span aria-hidden>·</span>
                    <span className="truncate">
                      {writer.describe({
                        userId: revision.byUserId,
                        name: revision.byUsername,
                        source: revision.source,
                        bot: revision.bot,
                      })}
                    </span>
                    {revision.pinned && (
                      <>
                        <span aria-hidden>·</span>
                        <Pin className="size-3 shrink-0" />
                        {tr("folios.history.pinned-badge")}
                      </>
                    )}
                  </span>
                </div>
                {/* Actions: intercept clicks so the menu never toggles the row. */}
                {/* Row expander; the toggle button inside is the control. */}
                {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
                <div
                  className="shrink-0"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  {/* Pin and Revert both write. The revision list itself is
                      a read and stays, which is what makes History useful to
                      a reader who cannot change anything. */}
                  {canWrite && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="minimal"
                            size="icon"
                            className="size-6"
                            aria-label={tr("folios.history.actions")}
                          />
                        }
                      >
                        <MoreVertical className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onClick={() => void pinAction.run(revision)}
                          disabled={busy}
                        >
                          {revision.pinned ? (
                            <PinOff className="size-4" />
                          ) : (
                            <Pin className="size-4" />
                          )}
                          {tr(
                            revision.pinned
                              ? "folios.history.unpin"
                              : "folios.editor.inspector.keep",
                          )}
                        </DropdownMenuItem>
                        {!isNewest && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => void revertAction.run(revision.id)}
                              disabled={busy}
                            >
                              <RotateCcw className="size-4" />
                              {tr("folios.editor.inspector.revert")}
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
                <span className="text-muted-foreground flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight
                    className={cn(
                      "size-4 transition-transform duration-200",
                      isExpanded && "rotate-90",
                    )}
                  />
                </span>
              </div>

              {/* Animated collapse: grid-rows 0fr→1fr interpolates height
                  without measuring. Body stays mounted so it transitions. */}
              <div
                className={cn(
                  "grid transition-[grid-template-rows] duration-200 ease-out",
                  isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                )}
              >
                <div className="overflow-hidden">
                  <div className="flex flex-col gap-2 border-t px-3 py-2.5">
                    <FolioHistoryRevisionSummary revision={revision} />
                    {props.folio.type !== "text" && isExpanded && (
                      <Suspense fallback={null}>
                        <FolioTableRevisionView
                          snapshot={revision.contentSnapshot}
                          title={revision.titleSnapshot}
                        />
                      </Suspense>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-muted-foreground/80 border-t px-3 py-2.5 text-[11px]">
        {tr("folios.editor.inspector.history-footer")}
      </p>
    </div>
  );
};

export default FolioHistoryTab;
