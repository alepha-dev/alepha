import { cn } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Pin } from "lucide-react";
import type { ReactElement } from "react";

import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import {
  formatCount,
  PINNED_CAP_CHARS,
  pinnedChars,
} from "../inspector/pinnedBudget.ts";
import FolioHomeRow from "./FolioHomeRow.tsx";

export interface FolioPinnedListProps {
  projectSlug: string;
}

/**
 * The folios every agent receives with the project, and the share of the
 * budget they take (#Q5964).
 */
const FolioPinnedList = (props: FolioPinnedListProps): ReactElement => {
  const { tr } = useI18n();
  const [folios] = useStore(userFoliosAtom);
  const pinned = folios.filter((folio) => folio.pinned);
  const used = pinnedChars(pinned);
  const over = used > PINNED_CAP_CHARS;

  return (
    <section data-testid="folio-pinned" className="min-w-0">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-[13px] font-semibold">
          {tr("folios.home.pinned")}
        </h2>
        <span
          className={cn(
            "folio-mono text-[11px] tabular-nums",
            over
              ? "text-amber-600 dark:text-amber-400"
              : "text-muted-foreground",
          )}
        >
          {formatCount(used)} / {formatCount(PINNED_CAP_CHARS)}
        </span>
      </div>
      <div className="bg-muted mb-1.5 h-1 overflow-hidden rounded-full">
        <div
          className={cn("h-full", over ? "bg-amber-500" : "bg-primary")}
          style={{
            width: `${Math.min(100, (used / PINNED_CAP_CHARS) * 100)}%`,
          }}
        />
      </div>
      <ul>
        {pinned.map((folio) => (
          <FolioHomeRow
            key={folio.id}
            projectSlug={props.projectSlug}
            folio={folio}
            icon={<Pin className="text-primary size-3.5 flex-none" />}
          />
        ))}
      </ul>
    </section>
  );
};

export default FolioPinnedList;
