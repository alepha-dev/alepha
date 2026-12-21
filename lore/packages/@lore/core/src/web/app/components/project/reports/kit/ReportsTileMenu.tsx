import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useClipboard,
} from "@alepha/ui";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Copy, Ellipsis } from "lucide-react";

import {
  ReportsCsv,
  type ReportsCsvRow,
} from "../../../../services/ReportsCsv.ts";
import ReportsTileAddToDashboard, {
  type ReportsTileMetric,
} from "./ReportsTileAddToDashboard.tsx";

export interface ReportsTileMenuProps {
  title: string;
  csv: readonly ReportsCsvRow[];
  metric?: ReportsTileMetric;
}

/**
 * A tile's kebab, over the tile the pointer is on, as `DashboardCard` draws
 * its own. A touch screen has no hover, so there it always shows.
 */
const ReportsTileMenu = (props: ReportsTileMenuProps) => {
  const { tr } = useI18n();
  const csv = useInject(ReportsCsv);
  const { copy } = useClipboard({
    copiedMessage: tr("reports.tile.csvCopied"),
    errorMessage: true,
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={tr("reports.tile.options", { args: [props.title] })}
        className="text-muted-foreground hover:bg-hover hover:text-foreground -me-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md opacity-0 transition-[opacity,background-color,color] group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 data-popup-open:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <Ellipsis className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-46">
        {props.metric ? (
          <ReportsTileAddToDashboard metric={props.metric} />
        ) : null}
        <DropdownMenuItem
          disabled={props.csv.length === 0}
          onClick={() => void copy(csv.serialize(props.csv))}
        >
          <Copy className="text-muted-foreground size-3.5" />
          {tr("reports.tile.copyCsv")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default ReportsTileMenu;
