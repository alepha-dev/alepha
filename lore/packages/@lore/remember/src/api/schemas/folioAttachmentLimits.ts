/**
 * What a folio attachment upload may be, read by the server's bucket and by
 * the browser before it sends a byte (#Q5125): one place, so the two never
 * disagree. Browser-safe, as everything under `api/schemas` is.
 */

/**
 * The bucket folio attachments go to. Value stays `archive-blobs`: it is
 * persisted on every existing `files` row.
 */
export const FOLIO_ATTACHMENT_BUCKET = "archive-blobs";

/** One folio attachment's cap, in megabytes. */
export const FOLIO_ATTACHMENT_MAX_SIZE_MB = 10;

/** The same cap, in bytes, as the browser compares a file's `size` to it. */
export const FOLIO_ATTACHMENT_MAX_BYTES =
  FOLIO_ATTACHMENT_MAX_SIZE_MB * 1024 * 1024;
