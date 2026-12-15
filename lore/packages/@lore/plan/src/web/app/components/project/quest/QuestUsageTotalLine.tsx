import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { QuestUsageTotal } from "../../../../../api/schemas/questUsageTotalSchema.ts";

export interface QuestUsageTotalLineProps {
  total: QuestUsageTotal;
  /**
   * Which side the line keeps to: the end on a rail, the start in an aside.
   */
  align?: "start" | "end";
}

/**
 * A usage total as one line (#E212, #Q5138): the headline dollars (job and
 * measured entries), then what it leaves out, each said rather than hidden:
 * the entries with no known dollars, never read as $0, and the
 * self-reported dollars, approximate and apart ("$3.40 + ≈$0.80
 * self-reported").
 */
const QuestUsageTotalLine = (props: QuestUsageTotalLineProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const usd = (value: number) =>
    `$${l(value, {
      number: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
    })}`;
  const { total } = props;
  // Self-reported dollars are shown only when some are known: one with no
  // price is unknown, never ≈$0.
  const selfReported = total.selfReported.entries > total.selfReported.unpriced;
  // Only self-reported entries: their approximate dollars are all there is.
  if (total.entries === 0) {
    return (
      <span
        className="text-muted-foreground tabular-nums"
        data-testid="usage-self-reported"
      >
        {selfReported
          ? tr("usage.total.selfReportedOnly", {
              args: [usd(total.selfReported.costUsd)],
            })
          : tr("usage.cost.unknown")}
      </span>
    );
  }
  const headline = total.entries > total.unpriced;

  return (
    <span
      className={
        props.align === "start"
          ? "flex flex-wrap items-baseline justify-start gap-x-1.5 tabular-nums"
          : "flex flex-wrap items-baseline justify-end gap-x-1.5 tabular-nums"
      }
    >
      {headline ? (
        <span className="font-medium" data-testid="usage-total">
          {usd(total.costUsd)}
        </span>
      ) : (
        <span className="text-muted-foreground" data-testid="usage-total">
          {tr("usage.cost.unknown")}
        </span>
      )}
      {headline && total.unpriced > 0 && (
        <span className="text-muted-foreground text-xs">
          {tr("usage.total.unpriced", { args: [String(total.unpriced)] })}
        </span>
      )}
      {selfReported && (
        <span
          className="text-muted-foreground text-xs"
          data-testid="usage-self-reported"
        >
          {tr("usage.total.selfReported", {
            args: [usd(total.selfReported.costUsd)],
          })}
        </span>
      )}
    </span>
  );
};

export default QuestUsageTotalLine;
