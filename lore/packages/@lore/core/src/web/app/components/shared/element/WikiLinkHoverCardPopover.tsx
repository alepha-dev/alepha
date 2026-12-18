import { FileImage, formatBytes } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import type { RefObject } from "react";
import { createPortal } from "react-dom";

import type { ElementReferenceRegistry } from "../../../registries/ElementReferenceRegistry.ts";
import { useHoverCardPosition } from "./useHoverCardPosition.ts";
import { brokenReasonKey, type HoverState } from "./WikiLinkHoverProvider.tsx";
import WikiLinkPreviewState from "./WikiLinkPreviewState.tsx";
import type { AttachmentRef } from "./wikiLinkResolver.ts";

export interface WikiLinkHoverCardPopoverProps {
  state: HoverState;
  projectId: number;
  attachmentByUuid: Map<string, AttachmentRef>;
  references: ElementReferenceRegistry;
  /**
   * Handed up so the delegated leave check can exempt the card: it is a
   * portal on `document.body`, positioned `fixed` over the pane, and its
   * events still bubble to the pane through React, so crossing into it must
   * not read as leaving the link.
   */
  cardRef: RefObject<HTMLDivElement | null>;
  onEnter: () => void;
  onLeave: () => void;
  /**
   * The link scrolled out of the visible pane, or left the document.
   */
  onAnchorHidden: () => void;
}

const WikiLinkHoverCardPopover = (props: WikiLinkHoverCardPopoverProps) => {
  const { state, projectId, attachmentByUuid } = props;
  const { tr } = useI18n();
  const target = state.target;

  // An attachment is the folio's own, already in hand: a lookup, never a
  // fetch. A reference's preview is its kind's, which fetches what it shows.
  const attachment =
    target.kind === "attachment"
      ? attachmentByUuid.get(target.fileId)
      : undefined;

  const { top, left } = useHoverCardPosition(
    state.anchorEl,
    props.onAnchorHidden,
    props.cardRef,
  );

  // On `document.body`, not beside the link (#Q4687): `position: fixed` is
  // relative to the viewport only while no ancestor has a `transform`. The
  // assistant's card has one once dragged, and its full screen dialog is
  // centred by one, so the card was drawn off by the container's offset and
  // clipped by its `overflow: hidden`: it never showed on a moved card. The
  // portal keeps React's tree, so its pointer events still reach the
  // provider's delegated handlers, and `cardRef` still exempts it. Above the
  // dialogs' and the floating card's own layers.
  return createPortal(
    // presentational popover that follows the anchor; no keyboard interaction expected.
    <div
      ref={props.cardRef}
      data-slot="wiki-link-hover-card"
      style={{ position: "fixed", top, left, zIndex: 60 }}
      className="bg-popover text-popover-foreground border-border w-[360px] max-w-[90vw] rounded-md border p-3 shadow-lg"
      onMouseEnter={props.onEnter}
      onMouseLeave={props.onLeave}
    >
      {target.kind === "broken" && (
        <div className="flex flex-col gap-1">
          <span className="text-danger-text flex items-center gap-1.5 text-sm font-semibold">
            <span aria-hidden>⚠</span>
            {tr("folios.wikilink.broken.title")}
          </span>
          <span className="text-muted-foreground text-xs">
            {tr(brokenReasonKey(target.reason, props.references))}
          </span>
        </div>
      )}
      {target.kind === "ref" && (
        <div className="flex flex-col gap-1">
          {/* What the item is, above every kind's own card (#Q4349). */}
          <span
            className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase"
            data-testid="wiki-link-kind"
          >
            {tr(`folios.wikilink.kind.${target.ref.kind}`, {
              default: target.ref.kind,
            })}
          </span>
          <target.ref.preview projectId={projectId} id={target.id} />
        </div>
      )}
      {target.kind === "attachment" && !attachment && (
        <WikiLinkPreviewState loading={false} />
      )}
      {attachment && (
        <div className="flex flex-col gap-1.5">
          {attachment.mime?.startsWith("image/") && (
            <FileImage
              id={attachment.fileId}
              alt={attachment.name}
              className="max-h-48 w-full rounded-sm border object-contain"
            />
          )}
          <span className="text-sm font-semibold break-all">
            {attachment.name}
          </span>
          <div className="text-muted-foreground flex flex-wrap gap-2 text-xs">
            {attachment.size != null && (
              <span>{formatBytes(attachment.size)}</span>
            )}
            {attachment.mime && <span>· {attachment.mime}</span>}
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
};

export default WikiLinkHoverCardPopover;
