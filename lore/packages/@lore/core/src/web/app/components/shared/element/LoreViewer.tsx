import {
  AttachmentLightbox,
  type PreviewableAttachment,
} from "@alepha/ui/lightbox";
import { type MarkdownLinkRenderer, MarkdownView } from "@alepha/ui/markdown";
import { type MouseEvent, type ReactNode, useState } from "react";

import { isPlainLeftClick } from "../../../hooks/useInspectorReference.ts";
import type { ElementRef } from "./elementRef.ts";
import type { WikiLinkLabel } from "./rewriteWikiLinks.ts";
import { useElementLinks } from "./useElementLinks.ts";
import WikiLinkHoverProvider from "./WikiLinkHoverProvider.tsx";

export interface LoreViewerProps {
  element: ElementRef;
  /**
   * The element's stored markdown, exactly as saved.
   */
  content: string;
  /**
   * Extra classes for the prose root — a per-surface reading face.
   */
  className?: string;
  /**
   * How every link renders, references included (`MarkdownView`'s
   * `renderLink`): the assistant's replies route the paths Lore knows and
   * leave the rest as text. The hover card finds the `<a href>` it returns.
   */
  renderLink?: MarkdownLinkRenderer;
  /**
   * What a resolved `[[…]]` reference reads as: its item's `title` (the
   * default), or the `reference` itself, `#Q12`, with the title written
   * after it kept. An assistant reply reads `#Q12` (#Q4687); the hover card
   * still names the item.
   */
  referenceLabel?: WikiLinkLabel;
  /**
   * Optional click handler for plain left-clicks on rendered links (#Q5583).
   * Returning `true` prevents navigation (e.g. opening a `#Q`, `#F` or `#E`
   * link inside the Chat or Agents inspector pane). Modifier and middle clicks
   * bypass this handler.
   */
  onReferenceClick?: (href: string) => boolean;
  /**
   * Optional inline node appended to the last top-level paragraph (or rendered
   * below a non-paragraph trailing block), forwarded to `MarkdownView` (#Q5653).
   */
  trailing?: ReactNode;
}

/**
 * Read-only markdown for any element, with `[[…]]` resolved to real links.
 *
 * The reader half of the pair `LoreViewer` / `LoreEditor`. Every surface
 * that shows an element's body goes through this, so `[[#F42]]`,
 * `[[#Q12]]`, `[[#E3]]`, `[[#P120]]` and `[[#R12]]` all behave the same
 * whether the reader is looking at a folio, a quest or an epic — they did
 * not before, and the epic description rendered raw `[[…]]` tokens as
 * literal text.
 *
 * Hovering or focusing a reference opens its hover card, the same one a
 * folio's reader gets (`WikiLinkHoverProvider`).
 *
 * Renders nothing for empty content rather than an empty `MarkdownView`;
 * callers own their own "no description yet" copy, which differs per
 * surface.
 */
const LoreViewer = (props: LoreViewerProps) => {
  const { rendered, attachments } = useElementLinks(
    props.element,
    props.content ?? "",
    props.referenceLabel,
  );

  const [zoom, setZoom] = useState<{
    items: PreviewableAttachment[];
    openId: string;
  } | null>(null);

  if (!props.content) return null;

  // Intercept plain left-clicks on references when the surface handles them
  // in place (#Q5583); otherwise click an image to see it full size (#Q3604),
  // through the same lightbox as attachments, paging every image of this body.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (props.onReferenceClick && isPlainLeftClick(event)) {
      const anchor =
        target instanceof Element
          ? (target.closest("a[href]") as HTMLAnchorElement | null)
          : null;
      const href = anchor?.getAttribute("href");
      if (href && props.onReferenceClick(href)) {
        event.preventDefault();
        return;
      }
    }
    if (!(target instanceof HTMLImageElement) || target.closest("a")) return;
    const images = [...event.currentTarget.querySelectorAll("img")].filter(
      (img) => !img.closest("a") && img.src,
    );
    const items = images.map((img, index) => ({
      fileId: `${index}:${img.src}`,
      name: img.alt || img.src.split("/").pop() || "",
      mimeType: "image/*",
      src: img.src,
    }));
    const at = images.indexOf(target);
    if (at < 0) return;
    event.preventDefault();
    setZoom({ items, openId: items[at].fileId });
  };

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- delegation for the images the markdown renders, which carry no handler of their own; the lightbox it opens takes the keyboard
    <div onClick={onClick} className="[&_img]:cursor-zoom-in">
      {/* The hover card on every `[[…]]` reference (#Q4349): chat, a
          description, a comment, a table folio's cells. */}
      <WikiLinkHoverProvider
        projectId={props.element.projectId}
        projectSlug={props.element.projectSlug}
        attachments={attachments}
      >
        <MarkdownView
          content={rendered}
          className={props.className}
          renderLink={props.renderLink}
          trailing={props.trailing}
        />
      </WikiLinkHoverProvider>
      <AttachmentLightbox
        items={zoom?.items ?? []}
        openId={zoom?.openId ?? null}
        onOpenChange={(open) => {
          if (!open) setZoom(null);
        }}
      />
    </div>
  );
};

export default LoreViewer;
