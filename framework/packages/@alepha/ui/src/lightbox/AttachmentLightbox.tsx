import * as React from "react";

void React;

import { AlephaError } from "alepha";
import { FileSources, useFileSource, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../core/Button.tsx";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "../core/Dialog.tsx";
import { Segmented } from "../core/Segmented.tsx";
import { cn } from "../core/utils.ts";
import { MarkdownView } from "../markdown/MarkdownView.tsx";
import { AttachmentHtmlPreview } from "./AttachmentHtmlPreview.tsx";
import { attachmentPreview, PREVIEW_MAX_BYTES } from "./attachmentPreview.ts";

export interface PreviewableAttachment {
  /**
   * Stable identifier for this attachment (used for `openId` matching and
   * default `/api/files/:fileId` URL resolution).
   */
  fileId: string;
  /**
   * File name displayed in the title bar and used for download / extension
   * detection.
   */
  name: string;
  /**
   * MIME type of the file.
   */
  mimeType: string;
  /**
   * Explicit URL serving the file when it is not `/api/files/:fileId`.
   */
  src?: string;
}

export interface AttachmentLightboxProps {
  /**
   * Previewable attachments in carousel order.
   */
  items: PreviewableAttachment[];
  /**
   * The `fileId` to open on, or `null` while closed.
   */
  openId: string | null;
  onOpenChange: (open: boolean) => void;
  /**
   * Optional custom URL resolver for an attachment. Defaults to
   * `item.src ?? \`/api/files/${item.fileId}\``.
   */
  resolveUrl?: (item: PreviewableAttachment) => string;
}

/**
 * Full-size attachment viewer with keyboard-navigable carousel, viewport
 * maximize toggle, and format-aware previews:
 *
 * - Images render inline (`<img>`).
 * - Videos render with native browser controls (`<video>`).
 * - Markdown renders through {@link MarkdownView}.
 * - HTML opens on a sandboxed rendered Preview tab with a Code tab beside it.
 * - Source/text files render syntax-highlighted through {@link MarkdownView}
 *   up to {@link PREVIEW_MAX_BYTES}.
 */
export const AttachmentLightbox = (props: AttachmentLightboxProps) => {
  const { tr } = useI18n();
  const [index, setIndex] = useState(0);
  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [maximized, setMaximized] = useState(false);

  // Re-seed from the clicked tile. Keyed on `openId` only so parent re-renders
  // rebuilding `items` do not snap the carousel back while paging.
  const [seed, setSeed] = useState({
    openId: props.openId,
    items: props.items,
  });
  if (seed.openId !== props.openId) {
    setSeed({ openId: props.openId, items: props.items });
    if (!props.openId) setMaximized(false);
    if (props.openId) {
      const at = props.items.findIndex((it) => it.fileId === props.openId);
      setIndex(at >= 0 ? at : 0);
    }
  }

  const count = props.items.length;
  const current = props.items[index];
  const preview = current
    ? attachmentPreview(current.name, current.mimeType)
    : { kind: "none" as const };
  const go = (delta: number) => setIndex((i) => (i + delta + count) % count);
  const isHtml = preview.kind === "text" && preview.html === true;

  // Each file opens on its preview tab regardless of the previous item's tab.
  const [tabFor, setTabFor] = useState(current?.fileId);
  if (tabFor !== current?.fileId) {
    setTabFor(current?.fileId);
    setTab("preview");
  }

  const fileUrl = current
    ? (props.resolveUrl?.(current) ??
      current.src ??
      `/api/files/${current.fileId}`)
    : undefined;
  const isTextual = preview.kind === "markdown" || preview.kind === "text";

  const files = useInject(FileSources);
  // Only a picture or a video is shown from its URL.
  const mediaSrc = useFileSource(
    props.openId && (preview.kind === "image" || preview.kind === "video")
      ? fileUrl
      : undefined,
  );

  const previewQuery = useQuery<
    | { url: string; tooLarge: true }
    | { url: string; tooLarge: false; text: string }
  >(
    {
      enabled: Boolean(props.openId && fileUrl && isTextual),
      handler: async ({ signal }) => {
        const url = fileUrl!;
        const res = await files.fetch(url, { signal });
        if (!res.ok) {
          throw new AlephaError(`Failed to fetch attachment (${res.status})`);
        }
        const size = Number(res.headers.get("content-length") ?? 0);
        if (size > PREVIEW_MAX_BYTES) {
          return { url, tooLarge: true as const };
        }
        const body = await res.text();
        if (body.length > PREVIEW_MAX_BYTES) {
          return { url, tooLarge: true as const };
        }
        return { url, tooLarge: false as const, text: body };
      },
      onError: () => {},
    },
    [props.openId, fileUrl, isTextual],
  );
  const currentPreview =
    previewQuery.data?.url === fileUrl ? previewQuery.data : undefined;
  const tooLarge = currentPreview?.tooLarge === true;
  const text =
    currentPreview && !currentPreview.tooLarge ? currentPreview.text : null;

  useEffect(() => {
    if (!props.openId || count < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('[role="tablist"]')) {
        return;
      }
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.openId, count]);

  if (!current || !fileUrl) {
    return null;
  }

  const maximizeLabel = maximized
    ? tr("lightbox.restore", { default: "Restore size" })
    : tr("lightbox.maximize", { default: "Maximize" });
  const downloadLabel = tr("lightbox.download", { default: "Download" });
  const closeLabel = tr("lightbox.close", { default: "Close" });

  return (
    <Dialog open={!!props.openId} onOpenChange={props.onOpenChange}>
      <DialogContent
        showCloseButton={false}
        data-maximized={maximized ? "" : undefined}
        className={cn(
          "grid-cols-[minmax(0,1fr)]",
          maximized
            ? "flex h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] flex-col sm:max-w-[calc(100vw-2rem)]"
            : "max-w-[92vw] sm:max-w-3xl",
        )}
      >
        <div className="flex items-center gap-1">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm">
            {current.name}
          </DialogTitle>
          <Button
            variant="minimal"
            intent="none"
            size="icon-sm"
            nativeButton={false}
            aria-label={downloadLabel}
            title={downloadLabel}
            render={<a href={fileUrl} download={current.name} />}
          >
            <Download className="size-4" />
          </Button>
          <Button
            type="button"
            variant="minimal"
            intent="none"
            size="icon-sm"
            data-testid="attachment-maximize"
            aria-pressed={maximized}
            aria-label={maximizeLabel}
            title={maximizeLabel}
            onClick={() => setMaximized((value) => !value)}
          >
            {maximized ? (
              <Minimize2 className="size-4" />
            ) : (
              <Maximize2 className="size-4" />
            )}
          </Button>
          <DialogClose
            render={
              <Button
                variant="minimal"
                intent="none"
                size="icon-sm"
                aria-label={closeLabel}
                title={closeLabel}
              />
            }
          >
            <X className="size-4" />
          </DialogClose>
        </div>

        {isHtml && (
          <Segmented
            size="sm"
            className="self-start"
            value={tab}
            onChange={(value) => setTab(value === "code" ? "code" : "preview")}
            options={[
              {
                value: "preview",
                label: tr("lightbox.tab.preview", { default: "Preview" }),
              },
              {
                value: "code",
                label: tr("lightbox.tab.code", { default: "Code" }),
              },
            ]}
          />
        )}

        <div
          className={cn(
            "flex min-w-0 items-center justify-center",
            maximized && "min-h-0 flex-1",
          )}
        >
          {preview.kind === "video" && (
            // oxlint-disable-next-line jsx-a11y/media-has-caption -- user-uploaded attachment without caption tracks
            <video
              key={current.fileId}
              src={mediaSrc}
              controls
              playsInline
              preload="metadata"
              data-testid="attachment-video"
              className={cn(
                "w-auto max-w-full rounded-md bg-black",
                maximized ? "h-full max-h-full" : "max-h-[70vh]",
              )}
            />
          )}

          {preview.kind === "image" && (
            <img
              src={mediaSrc}
              alt=""
              className={cn(
                "w-auto max-w-full rounded-md object-contain",
                maximized ? "h-full max-h-full" : "max-h-[70vh]",
              )}
            />
          )}

          {isTextual && (
            <div
              data-testid="attachment-text-preview"
              className={cn(
                preview.kind === "markdown"
                  ? "w-full min-w-0 overflow-auto rounded-md"
                  : "w-full min-w-0 [&_code]:w-max [&_code]:min-w-full [&_code]:overflow-x-visible [&_pre]:my-0",
                preview.kind === "markdown"
                  ? maximized
                    ? "h-full"
                    : "max-h-[70vh]"
                  : maximized
                    ? "h-full [&_pre]:h-full [&_pre]:max-h-full [&>div]:h-full"
                    : "[&_pre]:max-h-[70vh]",
              )}
            >
              {tooLarge ? (
                <p className="text-muted-foreground p-4 text-sm italic">
                  {tr("lightbox.previewTooLarge", {
                    default: "Too large to preview. Open the file instead.",
                  })}
                </p>
              ) : text === null ? (
                <p className="text-muted-foreground p-4 text-sm italic">
                  {tr("lightbox.loading", { default: "Loading…" })}
                </p>
              ) : isHtml && tab === "preview" ? (
                <AttachmentHtmlPreview
                  html={text}
                  title={current.name}
                  fill={maximized}
                />
              ) : (
                <MarkdownView
                  content={
                    preview.kind === "markdown"
                      ? text
                      : `\`\`\`${preview.language}\n${text}\n\`\`\``
                  }
                />
              )}
            </div>
          )}
        </div>

        {count > 1 && (
          <div className="flex items-center justify-center gap-3">
            <Button
              type="button"
              variant="solid"
              intent="none"
              size="icon-sm"
              aria-label={tr("lightbox.previous", { default: "Previous" })}
              onClick={() => go(-1)}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <p className="text-muted-foreground text-xs">
              {tr("lightbox.position", {
                default: "$1 of $2",
                args: [String(index + 1), String(count)],
              })}
            </p>
            <Button
              type="button"
              variant="solid"
              intent="none"
              size="icon-sm"
              aria-label={tr("lightbox.next", { default: "Next" })}
              onClick={() => go(1)}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
