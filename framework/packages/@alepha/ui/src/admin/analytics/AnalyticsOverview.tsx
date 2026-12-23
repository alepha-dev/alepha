import { AnalyticsCard } from "./AnalyticsCard.tsx";
import type { AnalyticsRange, AnalyticsTopic } from "./analyticsPageTypes.ts";
import type { AnalyticsTransport } from "./analyticsTypes.ts";

export interface AnalyticsOverviewProps {
  topics: AnalyticsTopic[];
  range: AnalyticsRange;
  transport: AnalyticsTransport;
  hrefOf: (view: string) => string;
}

export const AnalyticsOverview = (props: AnalyticsOverviewProps) => (
  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3 xl:grid-cols-4">
    {props.topics.map((topic) => (
      <AnalyticsCard
        key={topic.name}
        topic={topic}
        range={props.range}
        transport={props.transport}
        href={props.hrefOf(topic.name)}
      />
    ))}
  </div>
);
