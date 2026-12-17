import * as React from "react";

void React;

import { cn } from "../core/utils.ts";

export interface AttachmentHtmlPreviewProps {
  /**
   * The HTML source already fetched by the viewer.
   */
  html: string;
  /**
   * Fill the parent container's height instead of capping at `70vh`.
   */
  fill?: boolean;
  /**
   * Accessible frame title (typically the attachment's file name).
   */
  title: string;
}

/**
 * Sandboxed rendered preview for uploaded HTML attachments.
 *
 * Uses `sandbox="allow-scripts"` WITHOUT `allow-same-origin` so the document
 * executes on an opaque origin with no access to the host app's cookies,
 * storage, or authenticated API endpoints.
 */
export const AttachmentHtmlPreview = (props: AttachmentHtmlPreviewProps) => (
  <iframe
    data-testid="attachment-html-preview"
    title={props.title}
    sandbox="allow-scripts"
    srcDoc={props.html}
    className={cn(
      "border-border w-full rounded-md border bg-white",
      props.fill ? "h-full" : "h-[70vh]",
    )}
  />
);
