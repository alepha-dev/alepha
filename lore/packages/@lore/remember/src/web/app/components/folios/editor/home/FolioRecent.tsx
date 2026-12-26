import { cn, TimeAgo } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import type { ReactElement } from "react";

import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind } from "../../folioIconKind.ts";
import { useFolioWriter } from "../../useFolioWriter.ts";
import FolioHomeRow from "./FolioHomeRow.tsx";
import { useFolioRecent } from "./useFolioRecent.ts";

export interface FolioRecentProps {
  projectId: number;
  projectSlug: string;
}

/**
 * The folios changed last, who changed each and when (#Q5964).
 */
const FolioRecent = (props: FolioRecentProps): ReactElement => {
  const { tr } = useI18n();
  const writer = useFolioWriter();
  const { recent } = useFolioRecent(props.projectId);

  return (
    <section data-testid="folio-recent" className="min-w-0">
      <h2 className="mb-1.5 text-[13px] font-semibold">
        {tr("folios.home.recent")}
      </h2>
      <ul>
        {recent.map(({ folio, write }) => {
          return (
            <FolioHomeRow
              key={folio.id}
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
