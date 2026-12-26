import { useClient, useQuery, useStore } from "alepha/react";
import { useMemo } from "react";

import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import type { FolioLastWrite } from "../../../../../../api/schemas/folioLastWriteSchema.ts";
import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import { useCoalescedRead } from "../../useCoalescedRead.ts";
import { useFolioChanged } from "../../useFolioChanged.ts";

/**
 * The folios changed last, with the change, kept current as they change.
 *
 * `loading` until the first answer, or its failure: what holds the place of
 * the rows to come.
 */
export const useFolioRecent = (
  projectId: number,
): {
  recent: Array<{ folio: FolioTreeEntry; write: FolioLastWrite }>;
  loading: boolean;
} => {
  const api = useClient<FolioController>();
  const [folios] = useStore(userFoliosAtom);

  const { data, error, refetch } = useQuery(
    {
      key: ["folio-recent", projectId],
      handler: () => api.listRecentFolios({ params: { projectId }, query: {} }),
    },
    [api, projectId],
  );
  const readAgain = useCoalescedRead(() => void refetch());
  useFolioChanged(projectId, readAgain);

  const recent = useMemo(
    () =>
      (data ?? []).flatMap(({ folioId, write }) => {
        const folio = folios.find((f) => f.id === folioId);
        return folio ? [{ folio, write }] : [];
      }),
    [data, folios],
  );
  return { recent, loading: data === undefined && error === undefined };
};
