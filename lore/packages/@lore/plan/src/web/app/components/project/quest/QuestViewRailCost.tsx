import { HoverCard, HoverCardContent, HoverCardTrigger } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { CircleDollarSign } from "lucide-react";

import type { QuestUsageController } from "../../../../../api/controllers/QuestUsageController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { usageLabel } from "./questUsageFormat.ts";
import QuestUsageTotalLine from "./QuestUsageTotalLine.tsx";
import QuestViewRailCostEntry from "./QuestViewRailCostEntry.tsx";
import QuestViewRailRow from "./QuestViewRailRow.tsx";

export interface QuestViewRailCostProps {
  quest: QuestResource;
}

/**
 * What working the quest cost, on its rail (#E212, #Q5138): the dollars,
 * then who spent them ("3 sessions: Opus, Copilot, Antigravity"), and on
 * hover every entry with where its figures come from (a job, a measured
 * log, a self-report) and what its dollars are (billed, API equivalent, or
 * none). A quest with no entry shows no row.
 */
const QuestViewRailCost = (props: QuestViewRailCostProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<QuestUsageController>();
  const usage = useQuery(
    {
      key: ["quest-usage", props.quest.id],
      handler: () => api.getQuestUsage({ params: { id: props.quest.id } }),
      // A quest page without its cost is still the quest page.
      onError: () => {},
    },
    [api, props.quest.id],
  );
  const entries = usage.data?.entries ?? [];
  if (!usage.data || entries.length === 0) return null;

  // A job's entries (one per model) are one session.
  const sessions = new Set(entries.map((it) => it.jobId ?? it.id)).size;
  const names = [...new Set(entries.map(usageLabel))].join(", ");

  return (
    <QuestViewRailRow icon={CircleDollarSign} label={tr("quest.rail.cost")}>
      <HoverCard>
        <HoverCardTrigger
          delay={150}
          render={
            <span
              className="flex min-w-0 cursor-default flex-col items-end gap-0.5"
              data-testid="quest-cost"
            />
          }
        >
          <QuestUsageTotalLine total={usage.data.total} />
          <span className="text-muted-foreground text-xs">
            {sessions === 1
              ? tr("quest.rail.cost.sessions.one", { args: [names] })
              : tr("quest.rail.cost.sessions.other", {
                  args: [String(sessions), names],
                })}
          </span>
        </HoverCardTrigger>
        <HoverCardContent className="w-80" data-testid="quest-cost-card">
          <div className="text-muted-foreground mb-2 text-xs font-medium">
            {tr("usage.list.title")}
          </div>
          <ul className="flex flex-col gap-2">
            {entries.map((entry) => (
              <QuestViewRailCostEntry key={entry.id} entry={entry} />
            ))}
          </ul>
        </HoverCardContent>
      </HoverCard>
    </QuestViewRailRow>
  );
};

export default QuestViewRailCost;
