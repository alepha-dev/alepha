/**
 * Full-size attachment lightbox viewer for images, videos, markdown, HTML
 * (sandboxed rendered preview + syntax-highlighted source), and text files.
 *
 * Imports only `@alepha/ui` core primitives and `@alepha/ui/markdown`.
 *
 * @module alepha.ui.lightbox
 */

export {
  AttachmentHtmlPreview,
  type AttachmentHtmlPreviewProps,
} from "./AttachmentHtmlPreview.tsx";
export {
  AttachmentLightbox,
  type AttachmentLightboxProps,
  type PreviewableAttachment,
} from "./AttachmentLightbox.tsx";
export {
  type AttachmentPreview,
  attachmentPreview,
  PREVIEW_MAX_BYTES,
} from "./attachmentPreview.ts";
