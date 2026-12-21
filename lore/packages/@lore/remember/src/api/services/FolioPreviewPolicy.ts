import { $inject } from "alepha";
import { ServerHelmetProvider } from "alepha/server";

/**
 * Lets a page frame a blob it made itself, which is how a PDF folio is shown
 * (#Q5962): the file route only ever answers a download.
 */
export class FolioPreviewPolicy {
  protected readonly helmet = $inject(ServerHelmetProvider);

  constructor() {
    this.helmet.addCspSource("frame-src", "blob:");
  }
}
