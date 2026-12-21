import { useAlepha, useClient, useQuery } from "alepha/react";
import { useRouter } from "alepha/react/router";
import { useEffect, useState } from "react";

import type { FolioController } from "../../../../../api/controllers/FolioController.ts";
import type { FolioResource } from "../../../../../api/schemas/folioResourceSchema.ts";
import { currentFolioAttachmentsAtom } from "../../../atoms/currentFolioAttachmentsAtom.ts";
import { useCoalescedRead } from "../useCoalescedRead.ts";
import { useFolioChanged } from "../useFolioChanged.ts";
import type { FolioDraft } from "./useFolioDraft.ts";

export interface UseFolioLiveRefreshInput {
  /**
   * The folio the page opened with, absent on the create page.
   */
  folio?: FolioResource;
  /**
   * Whether the route loader left this folio in the `QueryCache`: only then
   * is a page opened from the cache checked against the server.
   */
  cached: boolean;
  draft: FolioDraft;
  saving: boolean;
  isProtected: boolean;
  /**
   * Shows the folio as the server has it now.
   */
  apply: (folio: FolioResource) => void;
}

/**
 * Keeps the open folio in step with the server: read again when a page is
 * opened from the cache (#Q4966), and as soon as anyone else changes it
 * (#Q5959), an agent over MCP included.
 *
 * Never over unsaved text: the read waits until nothing is left to save. A
 * person mid-sentence keeps their text, and their next save is the last one,
 * so it wins.
 */
export const useFolioLiveRefresh = (
  input: UseFolioLiveRefreshInput,
): FolioResource | undefined => {
  const { folio, draft, saving } = input;
  const alepha = useAlepha();
  const router = useRouter();
  const folioApi = useClient<FolioController>();

  // The server's `updatedAt` this page has not shown yet, empty when the
  // change is not in the folio's own row or anything may have changed.
  const [behind, setBehind] = useState<string | undefined>(undefined);

  const query = useQuery(
    {
      key: ["folio", folio?.projectId, folio?.shortId],
      // A live change does not turn this on, it calls `refetch`: turned on,
      // the query would read by itself, this page's own save included.
      enabled: input.cached && Boolean(folio) && !draft.dirty && !saving,
      staleTime: [30, "seconds"],
      initialData: folio,
      handler: async () =>
        (await folioApi.getByShortId({
          params: { projectId: folio!.projectId, shortId: folio!.shortId },
          query: {
            withLinks: true,
            withPath: true,
            withAttachments: true,
            withLastWrite: true,
          },
        })) as FolioResource,
      onSuccess: (refreshed) => {
        if (!folio || refreshed.id !== folio.id) return;
        if (refreshed.metadata?.attachments) {
          alepha.store.set(
            currentFolioAttachmentsAtom,
            refreshed.metadata.attachments,
          );
        }
        setBehind(undefined);
        // Read off the live form: a keystroke may have landed while the
        // folio was being read.
        if (refreshed.updatedAt === draft.savedAt || draft.isDirtyNow()) return;
        // Encrypted or decrypted by someone else: the key this page holds no
        // longer applies, so the page is opened again.
        if (refreshed.protected !== input.isProtected) {
          void router.reload();
          return;
        }
        input.apply(refreshed);
      },
      onError: () => {},
    },
    [folioApi, folio?.projectId, folio?.shortId],
  );

  const readAgain = useCoalescedRead(() => void query.refetch());
  useFolioChanged(folio?.projectId, (frame) => {
    if (frame && frame.folioId !== folio?.id) return;
    setBehind(frame?.updatedAt ?? "");
  });
  // A date no later than the last save is this page's own save, or a state
  // it already shows.
  const due =
    behind !== undefined &&
    !draft.dirty &&
    !saving &&
    !(behind && draft.savedAt && behind <= draft.savedAt);
  useEffect(() => {
    if (due) readAgain();
  }, [due, behind, readAgain]);

  const latest = query.data;
  return latest && latest.id === folio?.id && latest.metadata ? latest : folio;
};
