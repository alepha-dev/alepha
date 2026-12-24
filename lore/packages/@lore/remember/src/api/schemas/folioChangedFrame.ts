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
   * True beside `updatedAt` when a table's rows and columns changed with the
   * folio's own row: a revert (#Q6282).
   */
  rows?: boolean;
  /**
   * The mark of the page that wrote a table's rows or columns, as it sent it:
   * that page alone takes the frame for its own echo, never another tab of the
   * same member (#Q6282). Absent for a write no page signed.
   */
  page?: string;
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
   * True when an agent or the CLI wrote it, not a page.
   */
  machine?: boolean;
}
