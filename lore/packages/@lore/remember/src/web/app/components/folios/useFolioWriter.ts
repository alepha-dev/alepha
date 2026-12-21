import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";

import type { FolioLastWrite } from "../../../../api/schemas/folioLastWriteSchema.ts";

/**
 * How a folio's writer is called: the agent when one wrote it, else the
 * member (#Q5960).
 */
export const useFolioWriter = () => {
  const { tr } = useI18n();
  const auth = useAuth();
  const me = auth.user?.id;

  const nameOf = (write: Omit<FolioLastWrite, "at">): string => {
    if (write.source) {
      if (write.source.client) return write.source.client;
      return write.source.kind === "cli"
        ? tr("folios.writer.cli")
        : tr("folios.writer.agent");
    }
    return write.name ?? tr("feedback.thread.unknownAuthor");
  };

  return {
    nameOf,
    /**
     * Whether the reader wrote it by hand: an agent writing for them is not
     * them.
     */
    isMe: (write: Omit<FolioLastWrite, "at">): boolean =>
      !write.source && write.userId !== undefined && write.userId === me,
    /**
     * The writer as History names it: the agent and who it worked for.
     */
    describe: (write: Omit<FolioLastWrite, "at">): string => {
      const mine = write.userId !== undefined && write.userId === me;
      if (!write.source) return mine ? tr("folios.writer.you") : nameOf(write);
      return mine
        ? tr("folios.writer.for-you", { args: [nameOf(write)] })
        : tr("folios.writer.for", {
            args: [
              nameOf(write),
              write.name ?? tr("feedback.thread.unknownAuthor"),
            ],
          });
    },
  };
};
