import { formatAttachmentBytes } from "@lore/core/web";
import { AlephaError } from "alepha";
import { FileSources } from "alepha/react";
import { HttpError } from "alepha/server";

import {
  FOLIO_ATTACHMENT_BUCKET,
  FOLIO_ATTACHMENT_MAX_BYTES,
  FOLIO_ATTACHMENT_MAX_SIZE_MB,
} from "../../../../api/schemas/folioAttachmentLimits.ts";

/**
 * An upload the server, or the browser for it, refused (#Q5125): a file too
 * large, a type or a right it does not have. Its `status` is the 4xx, which
 * is what keeps it out of the error inbox: Sigil reports a 5xx or an error
 * with no status, never a refusal.
 */
export const FolioUploadRefusal = HttpError.extend({
  name: "FOLIO_UPLOAD_REFUSED",
  default: { status: 400 },
});

const refusal = (message: string, status: number) =>
  new FolioUploadRefusal({ status }, { message });

/** The sentences an upload's failure is told in, from the caller's `tr`. */
export interface FolioUploadMessages {
  /** `$1` the file, `$2` its size, `$3` the cap in megabytes. */
  tooLarge: (name: string, size: string, limitMb: string) => string;
  /** `$1` the file, `$2` its size: a 413 that said nothing more. */
  tooLargeForServer: (name: string, size: string) => string;
  /** `$1` the file, `$2` the server's own sentence. */
  refused: (name: string, reason: string) => string;
  /** `$1` the file, `$2` the status. */
  failed: (name: string, status: string) => string;
}

/**
 * Sends one file to the folio attachment bucket, and answers the stored
 * file's id. A file over the bucket's cap is refused here, before any byte
 * leaves the machine; a 4xx is thrown as a {@link FolioUploadRefusal} in a
 * sentence (the server's own when it gave one), never a bare status;
 * a 5xx stays an error, reported as one. `files` sends it with the session
 * where the browser alone would not: a caller passes the app's.
 */
export const uploadFolioFile = async (
  file: File,
  messages: FolioUploadMessages,
  name = file.name,
  files = new FileSources(),
): Promise<{ id: string }> => {
  if (file.size > FOLIO_ATTACHMENT_MAX_BYTES) {
    throw refusal(
      messages.tooLarge(
        name,
        formatAttachmentBytes(file.size),
        String(FOLIO_ATTACHMENT_MAX_SIZE_MB),
      ),
      413,
    );
  }
  const form = new FormData();
  form.append("file", file);
  const uploaded = await files.fetch(
    `/api/files?bucket=${encodeURIComponent(FOLIO_ATTACHMENT_BUCKET)}`,
    { method: "POST", body: form },
  );
  if (uploaded.ok) {
    return (await uploaded.json()) as { id: string };
  }
  const status = uploaded.status;
  if (status >= 400 && status < 500) {
    // The server's own words first: its limit may be lower than the
    // bucket's (an app-wide `maxFileSize`), which a 413 restating 10 MB
    // would contradict.
    const reason = await serverMessage(uploaded);
    throw refusal(
      reason
        ? messages.refused(name, reason)
        : status === 413
          ? messages.tooLargeForServer(name, formatAttachmentBytes(file.size))
          : messages.failed(name, String(status)),
      status,
    );
  }
  throw new AlephaError(messages.failed(name, String(status)));
};

/** The server's own sentence for a refusal, when its body carries one. */
const serverMessage = async (
  response: Response,
): Promise<string | undefined> => {
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === "string" && body.message.trim()
      ? body.message.trim()
      : undefined;
  } catch {
    return undefined;
  }
};
