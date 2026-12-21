/**
 * The kind of a folio change on the member feed.
 */
export const FOLIO_CHANGED = "folio.changed";

/**
 * What a folio write tells the open pages: which folio moved, never what is
 * in it. The page reads it again over HTTP, through the gates every read
 * goes through.
 */
export interface FolioChangedFrame {
  projectId: number;
  /**
   * The folio that changed. Absent when only the tree did: a directory, or a
   * move of several folios.
   */
  folioId?: string;
  /**
   * The folio's `updatedAt` after the write, so the page that made it knows
   * the frame for its own. Absent for a table's rows and columns, which are
   * not the folio's row.
   */
  updatedAt?: string;
  /**
   * True when the tree must be read again: a folio or a directory created,
   * renamed, moved, deleted or restored.
   */
  tree?: boolean;
  /**
   * Who wrote, when a person is behind the write.
   */
  userId?: string;
  /**
   * True when an agent or the CLI wrote it, not a page: the member's own
   * page must not take the frame for its own echo.
   */
  machine?: boolean;
}
