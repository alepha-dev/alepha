import { Badge } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { QuestUsageEntry } from "../../../../../api/schemas/questUsageEntrySchema.ts";
import { formatTokens, usageLabel } from "./questUsageFormat.ts";

export interface QuestViewRailCostEntryProps {
  entry: QuestUsageEntry;
}

/**
 * One entry of the card: who and which model, its source and cost kind, its
 * dollars (approximate when self-reported, "unknown" when none), and its
 * tokens and requests underneath as detail.
 */
const QuestViewRailCostEntry = (props: QuestViewRailCostEntryProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const { entry } = props;
  const dollars =
    entry.costUsd === undefined
      ? tr("usage.cost.unknown")
      : `${entry.source === "self-reported" ? "≈" : ""}$${l(entry.costUsd, {
          number: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
        })}`;
  // Only the figures the entry has: an absent count is unknown, not 0.
  const parts = (
    [
      ["usage.tokens.in", entry.inputTokens],
      ["usage.tokens.out", entry.outputTokens],
      ["usage.tokens.cacheRead", entry.cacheReadTokens],
      ["usage.tokens.cacheWrite", entry.cacheWriteTokens],
    ] as const
  ).flatMap(([key, value]) =>
    value === undefined ? [] : [tr(key, { args: [formatTokens(value)] })],
  );
  const tokens = parts.length ? parts.join(" · ") : undefined;

  return (
    <li className="flex flex-col gap-1" data-testid="quest-cost-entry">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-medium">
          {usageLabel(entry)}
          {entry.model && (
            <span className="text-muted-foreground ms-1.5 font-mono text-xs font-normal">
              {entry.model}
            </span>
          )}
        </span>
        <span
          className={
            entry.costUsd === undefined || entry.source === "self-reported"
              ? "text-muted-foreground shrink-0 text-sm tabular-nums"
              : "shrink-0 text-sm tabular-nums"
          }
        >
          {dollars}
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        <Badge variant="outline" className="font-normal">
          {tr(`usage.source.${entry.source}` as never)}
        </Badge>
        <Badge variant="outline" className="font-normal">
          {tr(`usage.costKind.${entry.costKind}` as never)}
        </Badge>
        {entry.split && (
          <Badge variant="outline" className="font-normal">
            {tr(`usage.split.${entry.split}` as never)}
          </Badge>
        )}
      </div>
      {(tokens || entry.requests !== undefined) && (
        <span className="text-muted-foreground text-xs tabular-nums">
          {[
            tokens,
            entry.requests !== undefined
              ? tr("usage.requests", { args: [String(entry.requests)] })
              : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      )}
    </li>
  );
};

export default QuestViewRailCostEntry;
