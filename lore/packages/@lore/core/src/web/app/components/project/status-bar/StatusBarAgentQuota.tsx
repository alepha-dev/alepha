import {
  Badge,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TimeAgo,
} from "@alepha/ui";
import { DateTimeProvider } from "alepha/datetime";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowUpRight, Zap } from "lucide-react";
import { useState } from "react";

import type { ProjectStatusBar } from "../../../../../api/schemas/projectStatusBarSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import ProjectStatusBarButton from "./ProjectStatusBarButton.tsx";

export interface StatusBarAgentQuotaProps {
  data?: ProjectStatusBar["agentQuota"];
}

/**
 * Default agent quota segment for the project status bar (#Q5518), on a
 * phone too in its compact form (#Q5842):
 * shows the tightest active rate-limit window (or exhausted/limited state)
 * with a mini bar and opens a popover detailing every reported window and
 * reset countdown.
 */
const StatusBarAgentQuota = (props: StatusBarAgentQuotaProps) => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState(false);

  const data = props.data;
  if (!data || !project) {
    return null;
  }

  const now = dateTime.nowMillis();
  const primary = data.windows.reduce<
    ProjectStatusBar["agentQuota"] extends infer Q
      ? Q extends { windows: Array<infer W> }
        ? W | undefined
        : never
      : never
  >((best, current) => {
    if (!best) return current;
    return current.usedPercent > best.usedPercent ? current : best;
  }, undefined);

  const limited = Boolean(data.limitedUntil || data.exhausted);
  const used = primary?.usedPercent ?? (limited ? 100 : 0);
  const tone =
    limited || used >= 90 ? "danger" : used >= 75 ? "warning" : "default";

  const formatReset = (resetsAt?: string): string | undefined => {
    if (!resetsAt) return undefined;
    const target = Date.parse(resetsAt);
    if (Number.isNaN(target)) return undefined;
    const diffMs = target - now;
    if (diffMs <= 0) return undefined;
    const totalMinutes = Math.max(1, Math.round(diffMs / 60_000));
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    return `${minutes}m`;
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ProjectStatusBarButton
            open={open}
            tone={tone}
            data-testid="status-bar-quota"
            aria-label={tr("statusBar.quota.title")}
          />
        }
      >
        <Zap className="size-3 shrink-0" />
        {data.exhausted ? (
          <span>{tr("statusBar.quota.exhausted")}</span>
        ) : data.limitedUntil ? (
          <span>{tr("statusBar.quota.limited")}</span>
        ) : primary ? (
          <>
            <span>{primary.label}</span>
            {/* The bar goes on a phone (#Q5842): the label and the
                percentage say it. */}
            <span
              className="bg-foreground/15 inline-flex h-1.5 w-7 overflow-hidden rounded-full max-md:hidden"
              aria-hidden="true"
            >
              <span
                className={cn(
                  "h-full rounded-full transition-all",
                  used >= 90
                    ? "bg-danger"
                    : used >= 75
                      ? "bg-warning"
                      : "bg-primary",
                )}
                style={{ width: `${used}%` }}
              />
            </span>
            <span>{used}%</span>
          </>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        arrow
        className="w-80 max-w-[calc(100vw-1rem)] p-0"
        data-testid="status-bar-quota-popover"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-xs font-semibold">{data.name}</span>
            <Badge
              variant="tint"
              tone="neutral"
              className="h-4 px-1.5 text-[10px]"
            >
              {data.provider}
            </Badge>
          </div>
          {data.exhausted ? (
            <Badge
              variant="tint"
              tone="danger"
              className="h-4 px-1.5 text-[10px]"
            >
              {tr("statusBar.quota.exhausted")}
            </Badge>
          ) : data.limitedUntil ? (
            <Badge
              variant="tint"
              tone="danger"
              className="h-4 px-1.5 text-[10px]"
            >
              {tr("statusBar.quota.limited")}
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-col gap-2.5 px-3 py-2.5">
          {data.limitedUntil && (
            <p className="text-danger-text text-xs">
              {tr("accounts.quota.limited", {
                args: [dateTime.of(data.limitedUntil).format("lll")],
              })}
            </p>
          )}
          {data.windows.map((window) => {
            const reset = formatReset(window.resetsAt);
            const pct = window.usedPercent;
            return (
              <div key={window.label} className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="flex items-center gap-1.5 font-medium">
                    <span>{window.label}</span>
                    {window.overage && (
                      <Badge
                        variant="tint"
                        tone="warning"
                        className="h-4 px-1 text-[10px]"
                      >
                        {tr("statusBar.quota.overage")}
                      </Badge>
                    )}
                  </span>
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    <span
                      className={cn(
                        "font-medium",
                        pct >= 90
                          ? "text-danger-text"
                          : pct >= 75
                            ? "text-warning-text"
                            : "text-foreground",
                      )}
                    >
                      {pct}%
                    </span>
                    {reset && (
                      <span className="text-[11px]">
                        ({tr("hosts.tools.quotaResets", { args: [reset] })})
                      </span>
                    )}
                  </span>
                </div>
                <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      pct >= 90
                        ? "bg-danger"
                        : pct >= 75
                          ? "bg-warning"
                          : "bg-primary",
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
          {data.asOf && (
            <span className="text-muted-foreground text-[11px]">
              {tr("accounts.quota.asOf")} <TimeAgo value={data.asOf} />
            </span>
          )}
        </div>
        <Link
          href={`/${project.slug}/settings/accounts`}
          onClick={() => setOpen(false)}
          className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1 border-t px-3 py-1.5 text-xs transition-colors"
          data-testid="status-bar-quota-all"
        >
          {tr("statusBar.quota.manage")}
          <ArrowUpRight className="size-3" />
        </Link>
      </PopoverContent>
    </Popover>
  );
};

export default StatusBarAgentQuota;
