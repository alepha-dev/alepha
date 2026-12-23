import type {
  AdminAnalyticsViewResult,
  AnalyticsTabResource,
} from "alepha/api/analytics";
import { useAction, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useMemo, useState } from "react";

import { Button } from "../../core/Button.tsx";
import { AnalyticsDeleteTab } from "./AnalyticsDeleteTab.tsx";
import { AnalyticsExplore } from "./AnalyticsExplore.tsx";
import { analyticsWhere } from "./analyticsFilters.ts";
import { AnalyticsMessage } from "./AnalyticsMessage.tsx";
import type {
  AnalyticsFilters,
  AnalyticsRange,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import type { AnalyticsQuestion } from "./analyticsQuestion.ts";
import {
  isAnalyticsTabAskable,
  savedAnalyticsFilters,
  storedAnalyticsQuestion,
} from "./analyticsSavedTabs.ts";
import type { AnalyticsTransport } from "./analyticsTypes.ts";

export interface AnalyticsSavedTabProps {
  tab: AnalyticsTabResource;
  topics: AnalyticsTopic[];
  range: AnalyticsRange;
  transport: AnalyticsTransport;
  /**
   * The list of tabs is no longer what it was.
   */
  onSaved: () => void;
  onDeleted: () => void;
}

/**
 * A question someone saved. Changing it changes nothing for the others until
 * it is saved again.
 */
export const AnalyticsSavedTab = (props: AnalyticsSavedTabProps) => {
  const { tr } = useI18n();
  const { onSaved, range, tab, topics, transport } = props;
  const saved = {
    dataset: tab.dataset,
    metric: tab.metric,
    by: tab.dimension,
  };
  const [question, setQuestion] = useState<AnalyticsQuestion>(saved);
  const [edited, setEdited] = useState<Record<string, AnalyticsFilters>>({});
  const askable = isAnalyticsTabAskable(topics, tab);
  const stored = savedAnalyticsFilters(tab);

  // A tab stores keys. Their names are the server's to give, and are not
  // stored: one may be a person's.
  const { data: named } = useQuery<AdminAnalyticsViewResult>(
    {
      key: ["admin-analytics", transport.id, "tab", tab.id, tab.filters],
      staleTime: [1, "minute"],
      enabled: askable && Object.keys(tab.filters).length > 0,
      handler: () =>
        transport.readView(tab.dataset, {
          range: "today",
          where: analyticsWhere(stored),
        }),
    },
    [transport, tab.id, tab.filters],
  );
  // One object while nothing changes: it is an effect dependency below.
  const filters = useMemo(
    () => ({
      [tab.dataset]: savedAnalyticsFilters(tab, named?.filters),
      ...edited,
    }),
    [tab, named, edited],
  );

  const save = useAction<[Parameters<typeof storedAnalyticsQuestion>[0]]>(
    {
      handler: async (_context, current) => {
        await transport.tabs?.save?.(
          { name: tab.name, ...storedAnalyticsQuestion(current) },
          tab.id,
        );
        onSaved();
      },
    },
    [transport, tab, onSaved],
  );

  const remove = transport.tabs?.remove;
  const deletion = remove ? (
    <AnalyticsDeleteTab
      tab={tab}
      onDelete={remove}
      onDeleted={props.onDeleted}
    />
  ) : null;

  if (!askable) {
    return (
      <div className="flex flex-col items-center gap-1">
        <AnalyticsMessage>
          {tr("admin.analytics.tabGone", {
            default: "This tab reads something this app no longer measures.",
          })}
        </AnalyticsMessage>
        {deletion}
      </div>
    );
  }

  return (
    <AnalyticsExplore
      topics={topics}
      range={range}
      transport={transport}
      question={question}
      onQuestion={setQuestion}
      filters={filters}
      onFilters={(dataset, next) => setEdited({ ...edited, [dataset]: next })}
      actions={(asked) => {
        const now = storedAnalyticsQuestion(asked);
        const changed =
          now.dataset !== tab.dataset ||
          now.metric !== tab.metric ||
          now.dimension !== tab.dimension ||
          !sameFilters(now.filters, tab.filters);
        return (
          <>
            {changed && transport.tabs?.save ? (
              <Button
                size="sm"
                variant="outlined"
                loading={save.loading}
                onClick={() => save.run(asked)}
              >
                {tr("admin.analytics.save", { default: "Save" })}
              </Button>
            ) : null}
            {deletion}
          </>
        );
      }}
    />
  );
};

const sameFilters = (
  a: Record<string, string | number>,
  b: Record<string, string | number>,
): boolean =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([by, key]) => b[by] === key);
