import { cn, TimeAgo } from "@alepha/ui";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import type { ReactElement } from "react";

import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind } from "../../folioIconKind.ts";
import { useCoalescedRead } from "../../useCoalescedRead.ts";
import { useFolioChanged } from "../../useFolioChanged.ts";
import { useFolioWriter } from "../../useFolioWriter.ts";
import FolioHomeRow from "./FolioHomeRow.tsx";

export interface FolioRecentProps {
  projectId: number;
  projectSlug: string;
}

/**
 * The folios changed last, who changed each and when (#Q5964).
 */
const FolioRecent = (props: FolioRecentProps): ReactElement => {
  const { tr } = useI18n();
  const api = useClient<FolioController>();
  const writer = useFolioWriter();
  const [folios] = useStore(userFoliosAtom);

  const { data, refetch } = useQuery(
    {
      key: ["folio-recent", props.projectId],
      handler: () =>
        api.listRecentFolios({
          params: { projectId: props.projectId },
          query: {},
        }),
    },
    [api, props.projectId],
  );
  const readAgain = useCoalescedRead(() => void refetch());
  useFolioChanged(props.projectId, readAgain);

  return (
    <section data-testid="folio-recent" className="min-w-0">
      <h2 className="mb-1.5 text-[13px] font-semibold">
        {tr("folios.home.recent")}
      </h2>
      <ul>
        {data?.map(({ folioId, write }) => {
          const folio = folios.find((f) => f.id === folioId);
          if (!folio) return null;
          return (
            <FolioHomeRow
              key={folioId}
              projectSlug={props.projectSlug}
              folio={folio}
              icon={<FolioIcon kind={folioIconKind(folio)} />}
            >
              <span
                className={cn(
                  "text-muted-foreground max-w-32 flex-none truncate text-[13px]",
                  writer.isMe(write) && "first-letter:uppercase",
                )}
              >
                {writer.isMe(write)
                  ? tr("folios.writer.you")
                  : writer.nameOf(write)}
              </span>
              <TimeAgo
                value={write.at}
                compact
                live
                className="text-muted-foreground w-10 flex-none text-right text-[13px] tabular-nums"
              />
            </FolioHomeRow>
          );
        })}
      </ul>
    </section>
  );
};

export default FolioRecent;
