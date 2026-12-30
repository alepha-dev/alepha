import { SubscriptionBell } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import type { MonitorDetailResource } from "../../../../../api/schemas/monitorDetailResourceSchema.ts";
import MonitorLatencyChart from "./MonitorLatencyChart.tsx";
import MonitorPeriodBar from "./MonitorPeriodBar.tsx";
export interface MonitorDetailBodyProps {
  data: MonitorDetailResource;
  /**
   * Controls on the title row, beside the bell: the Uptime tab's window
   * select (#Q3696), where a row of its own used to hold it alone.
   */
  actions?: ReactNode;
}
const MonitorDetailBody = (props: MonitorDetailBodyProps) => {
  const { tr, l } = useI18n();
  const data = props.data;
  const monitor = data.monitor;
  const status =
    monitor.status === "up" && monitor.lastResult === "latency"
      ? "latency"
      : monitor.status;
  return (
    <div className="flex flex-col gap-6">
      <header>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="min-w-0 text-2xl font-semibold break-words">
            {monitor.name}
          </h1>
          <div className="flex items-center gap-2">
            {props.actions}
            {/* This monitor's alerts (#Q3611): down and recovered, scoped to
              it, independent of the bell on /apps. */}
            <SubscriptionBell
              events={["monitor.down", "monitor.up"]}
              filter={monitor.id}
              label={tr("uptime.subscription.label")}
              description={tr("uptime.subscription.description")}
              testId="monitor-subscription-bell"
            />
          </div>
        </div>
        <p className="text-muted-foreground mt-1 text-sm break-all">
          {tr(`uptime.kind.${monitor.kind}`)}
          {monitor.target ? `: ${monitor.target}` : ""}
        </p>
        <p className="mt-3 font-medium">
          {tr(`uptime.status.${status}`)}{" "}
          <span className="text-muted-foreground text-sm font-normal">
            {tr("uptime.since", {
              args: [l(monitor.statusSince, { date: "lll" })],
            })}
          </span>
        </p>
        {monitor.lastError && (
          <p className="text-danger-text mt-2 text-sm break-words">
            {monitor.lastError}
          </p>
        )}
        {monitor.certExpiresAt && (
          <p className="mt-2 text-sm">
            {tr("uptime.certExpiry", {
              args: [l(monitor.certExpiresAt, { date: "lll" })],
            })}
          </p>
        )}
      </header>
      <div className="bg-card rounded-lg border p-4">
        {/* The whole selected window, not the last 50 checks (#Q4009). */}
        <h2 className="mb-3 text-sm font-medium">
          {tr(`uptime.checksOver.${data.window}`)}
        </h2>
        <MonitorPeriodBar buckets={data.bar} />
      </div>
      {data.estimated && (
        <p className="text-muted-foreground text-sm">
          {tr("uptime.estimated")}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {data.uptime.map((card) => (
          <div key={card.window} className="bg-card rounded-lg border p-4">
            <h2 className="text-muted-foreground text-sm">
              {tr(`uptime.window.${card.window}`)}
            </h2>
            <p className="mt-2 text-2xl font-semibold tabular-nums">
              {card.uptimePct === null
                ? tr("uptime.notMeasured")
                : l(card.uptimePct / 100, {
                    number: { style: "percent", maximumFractionDigits: 2 },
                  })}
            </p>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{tr("uptime.bucketNote")}</p>
      {/* The app calls Lore: a push monitor has nothing to time (#Q6562). */}
      {monitor.kind !== "push" && (
        <div className="bg-card rounded-lg border p-4">
          <MonitorLatencyChart points={data.points} />
        </div>
      )}
      <section className="bg-card rounded-lg border p-4">
        <h2 className="font-semibold">{tr("uptime.incidents")}</h2>
        <p className="text-muted-foreground mb-3 text-xs">
          {tr("uptime.incidentLimit")}
        </p>
        {data.incidents.length ? (
          <ol className="divide-y">
            {data.incidents.map((incident) => (
              <li key={incident.id} className="py-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <span>{l(incident.startedAt, { date: "lll" })}</span>
                  <span>
                    {incident.endedAt
                      ? l(incident.endedAt, { date: "lll" })
                      : tr("uptime.ongoing")}
                  </span>
                </div>
                <p className="mt-1 font-medium">
                  {tr("uptime.duration", {
                    args: [l(Math.round(incident.durationSecs))],
                  })}
                  : {incident.cause}
                </p>
                {incident.lastError && (
                  <p className="text-muted-foreground mt-1 break-words">
                    {incident.lastError}
                  </p>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted-foreground py-4 text-sm">
            {tr("uptime.noIncidents")}
          </p>
        )}
      </section>
    </div>
  );
};
export default MonitorDetailBody;
