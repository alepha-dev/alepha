import { Button } from "@alepha/ui";
import {
  currentProjectAtom,
  formatReference,
  isReferenceKind,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { ArrowUpRight, File as FileIcon } from "lucide-react";
import type { ReactElement } from "react";

import type {
  FolioLinks,
  FolioResource,
} from "../../../../../../api/schemas/folioResourceSchema.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind } from "../../folioIconKind.ts";
import FolioGraph from "../graph/FolioGraph.tsx";
import FolioAttachments from "./FolioAttachments.tsx";

export interface FolioLinksTabProps {
  /**
   * `undefined` in create mode — nothing has been saved yet, so there is
   * nothing to resolve links against.
   *
   * Typed as `FolioResource` (the bare `Folio` entity plus an optional
   * `metadata`), not the bare `Folio` type `FolioInspectorProps` uses —
   * `Folio` structurally satisfies `FolioResource` (`metadata` is
   * optional), so `FolioInspector` can still pass its own `folio` prop
   * straight through with no cast. The route loader populates `metadata`
   * at runtime (`getByShortId({ query: { withLinks: true } })`); the bare
   * `Folio` type just doesn't know that, the same gap `WorkRouter.ts`'s
   * `projectFoliosFolio.head()` already casts around.
   */
  folio?: FolioResource;
  /**
   * Whether the tab is the one on screen: the graph reads the whole
   * project's links, so it is not mounted behind another tab.
   */
  active: boolean;
  /**
   * A protected folio's files are not renamed or deleted here.
   */
  protectedFolio?: boolean;
  onAttachmentRenamed?: (from: string, to: string) => void;
}

type Ref = FolioLinks["outbound"][number] | FolioLinks["inbound"][number];

/**
 * The Links tab: a small graph of the folios one link away (#Q5964), then
 * every link of the folio, its own first. Reads `folio.metadata?.links`,
 * which the route loader populates (`withLinks: true`).
 *
 * It is the only place the inbound links appear. A row says nothing of the
 * text around the link: the server sends none.
 */
const FolioLinksTab = (props: FolioLinksTabProps): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();
  const [project] = useStore(currentProjectAtom);
  const [folios] = useStore(userFoliosAtom);
  const projectSlug = project ? project.slug : "";

  const links = props.folio?.metadata?.links;
  const inbound = links?.inbound ?? [];
  const outbound = links?.outbound ?? [];

  const hasFolio = [...inbound, ...outbound].some(
    (ref) => ref.kind === "folio",
  );

  const attachments = props.folio && (
    <FolioAttachments
      folioId={props.folio.id}
      projectId={props.folio.projectId}
      disabled={props.protectedFolio}
      onRenamed={props.onAttachmentRenamed}
    />
  );

  if (inbound.length === 0 && outbound.length === 0) {
    return (
      <div className="flex flex-col">
        <p className="text-muted-foreground px-3 py-4 text-center text-xs italic">
          {tr("folios.editor.inspector.no-links")}
        </p>
        {attachments}
      </div>
    );
  }

  const renderRefs = (refs: Ref[]) => (
    <ul className="flex flex-col gap-0.5 px-1.5">
      {refs.map((ref) => {
        // Only folios sit in the directory tree, so only they have a path.
        const place = [
          ...((ref.kind === "folio" ? ref.path : undefined) ?? []).map(
            (p) => p.name,
          ),
          ref.title,
        ].join("/");
        const linked =
          ref.kind === "folio"
            ? folios.find((folio) => folio.shortId === ref.shortId)
            : undefined;
        const label = (
          <>
            <span className="min-w-0 flex-1 truncate text-left" title={place}>
              {ref.title}
            </span>
            <span className="folio-mono text-muted-foreground shrink-0 text-[10px]">
              {isReferenceKind(ref.kind)
                ? formatReference(ref.kind, ref.shortId)
                : ""}
            </span>
          </>
        );

        // No client-addressable target: a plain, non-navigable row instead
        // of a link to the wrong document.
        //
        // `comment` is here deliberately. Comments do not exist yet as a
        // route but `linkSourceKind` already names them, and the route
        // switch below ends in a folio fallback — so without this guard the
        // first comment backlink would render as a link to a folio whose id
        // it merely shares the shape of. A row that goes nowhere is the
        // honest placeholder until comments have a route.
        //
        // `feedback` has no page of its own, and a `release` with no tag has
        // no URL either (`/releases/:releaseTag`), so both join the plain
        // row. A tagged release navigates below.
        const releaseTag = "tag" in ref ? ref.tag : undefined;
        if (
          ref.kind === "comment" ||
          ref.kind === "feedback" ||
          (ref.kind === "release" && !releaseTag)
        ) {
          return (
            <li key={`${ref.kind}-${ref.shortId}`}>
              <div className="text-muted-foreground/70 flex w-full items-center gap-2 px-2 py-1.5 text-sm">
                <FileIcon className="size-3.5 shrink-0" />
                {label}
              </div>
            </li>
          );
        }

        const route =
          ref.kind === "quest"
            ? "projectQuest"
            : ref.kind === "epic"
              ? "projectEpic"
              : ref.kind === "release"
                ? "projectRelease"
                : "projectFoliosFolio";
        // Every element route names its param differently, and the router
        // merges the CURRENT route's params before yours — so passing the
        // wrong name silently inherits the open folio's id instead of
        // erroring. See `WorkRouter`'s note on `:epicNumber`. A release is
        // addressed by its tag, not its number.
        const idParam =
          ref.kind === "epic"
            ? "epicNumber"
            : ref.kind === "release"
              ? "releaseTag"
              : "shortId";
        const idValue =
          ref.kind === "release" ? String(releaseTag) : String(ref.shortId);
        return (
          <li key={`${ref.kind}-${ref.shortId}`}>
            <Button
              variant="minimal"
              size="sm"
              className="h-auto w-full justify-start gap-2 px-2 py-1.5"
              href={router.path(route, {
                params: {
                  projectSlug,
                  [idParam]: idValue,
                },
              })}
            >
              {ref.kind === "folio" ? (
                <FolioIcon kind={folioIconKind(linked ?? {})} />
              ) : (
                <ArrowUpRight className="text-muted-foreground size-3.5 shrink-0" />
              )}
              {label}
            </Button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="flex flex-col gap-4 py-2">
      {hasFolio && props.active && (
        <div className="mx-2 h-52 overflow-hidden rounded-lg border">
          <FolioGraph currentFolioId={props.folio?.id} local />
        </div>
      )}
      {outbound.length > 0 && (
        <section>
          <h3 className="text-muted-foreground mb-1 px-3 text-[10.5px] font-medium tracking-[0.1em] uppercase">
            {tr("folios.editor.inspector.outgoing")}
          </h3>
          {renderRefs(outbound)}
        </section>
      )}
      {inbound.length > 0 && (
        <section>
          <h3 className="text-muted-foreground mb-1 px-3 text-[10.5px] font-medium tracking-[0.1em] uppercase">
            {tr("folios.editor.inspector.backlinks")}
          </h3>
          {renderRefs(inbound)}
        </section>
      )}
      {attachments}
    </div>
  );
};

export default FolioLinksTab;
