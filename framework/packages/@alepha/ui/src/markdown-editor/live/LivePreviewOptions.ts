import type { ReactNode } from "react";

/**
 * What the app knows and the live preview does not: how its own references
 * read. Every function is called again on each render, so it may close over
 * data that is still loading.
 */
export interface LivePreviewOptions {
  /**
   * Rewrites a piece of the source into the markdown a reader sees, as the
   * app does for `MarkdownView`: a reference token into a link or an image,
   * a relative path into a URL.
   */
  resolve?: (markdown: string) => string;
  /**
   * Matches one reference token of the app, such as `[[#12]]`. Each match
   * outside code goes through {@link resolve}.
   */
  references?: RegExp;
  /**
   * Draws a line that holds one reference and nothing else, such as an
   * embedded table. `undefined` leaves the line to {@link resolve}.
   */
  renderBlock?: (line: string) => ReactNode | undefined;
}
