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
 */
export const useFolioRecent = (
  projectId: number,
): Array<{ folio: FolioTreeEntry; write: FolioLastWrite }> => {
  const api = useClient<FolioController>();
  const [folios] = useStore(userFoliosAtom);

  const { data, refetch } = useQuery(
    {
      key: ["folio-recent", projectId],
      handler: () => api.listRecentFolios({ params: { projectId }, query: {} }),
    },
    [api, projectId],
  );
  const readAgain = useCoalescedRead(() => void refetch());
  useFolioChanged(projectId, readAgain);

  return useMemo(
    () =>
      (data ?? []).flatMap(({ folioId, write }) => {
        const folio = folios.find((f) => f.id === folioId);
        return folio ? [{ folio, write }] : [];
      }),
    [data, folios],
  );
};
