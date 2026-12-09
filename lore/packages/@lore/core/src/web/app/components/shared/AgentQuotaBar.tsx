import { cn } from "@alepha/ui";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { HostJobToolQuota } from "../../../../api/schemas/hostInventoryJobsSchema.ts";
import type { I18n } from "../../services/I18n.ts";

export interface AgentQuotaBarProps {
  /**
   * Usage quota buckets reported by the agent CLI on a host (`tool.quota`).
   */
  quota?: HostJobToolQuota[];
  /**
   * Optional className for layout adjustments.
   */
  className?: string;
}

/**
 * Compact quota indicator (#E201): shows the primary group's
 * windows (e.g. `5h` and `weekly`) with a subtle progress bar, percentage
 * used, and reset countdown, while exposing the full breakdown across all
 * groups in its tooltip.
 */
export const AgentQuotaBar = (props: AgentQuotaBarProps) => {
  const { tr } = useI18n<I18n, "en">();
  const dateTime = useInject(DateTimeProvider);
  const buckets = props.quota;
  if (!buckets || buckets.length === 0) return null;

  const now = dateTime.nowMillis();
  const primaryGroup = buckets[0]?.group;
  const visible = (
    primaryGroup ? buckets.filter((it) => it.group === primaryGroup) : buckets
  ).slice(0, 2);

  const tooltip = formatQuotaTooltip(buckets, now, tr);

  return (
    <span
      className={cn(
        "text-muted-foreground inline-flex flex-wrap items-center gap-2 text-xs",
        props.className,
      )}
      title={tooltip}
      data-testid="agent-quota-bar"
    >
      {visible.map((bucket) => {
        const used = Math.max(0, Math.min(100, Math.round(bucket.usedPercent)));
        const reset = formatResetCountdown(bucket.resetsAt, now);
        return (
          <span
            key={`${bucket.group ?? ""}:${bucket.label}`}
            className="inline-flex items-center gap-1 tabular-nums"
            data-testid={`agent-quota-bucket-${bucket.label}`}
          >
            <span>{bucket.label}</span>
            <span
              className="bg-muted inline-flex h-1.5 w-8 overflow-hidden rounded-full"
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
            <span
              className={cn(
                used >= 90
                  ? "text-danger font-medium"
                  : used >= 75
                    ? "text-warning"
                    : "text-foreground/80",
              )}
            >
              {used}%
            </span>
            {reset && (
              <span className="text-muted-foreground/80">({reset})</span>
            )}
          </span>
        );
      })}
    </span>
  );
};

const formatResetCountdown = (
  resetsAt: string | undefined,
  nowMs: number,
): string | undefined => {
  if (!resetsAt) return undefined;
  const target = Date.parse(resetsAt);
  if (Number.isNaN(target)) return undefined;
  const diffMs = target - nowMs;
  if (diffMs <= 0) return undefined;
  const totalMinutes = Math.max(1, Math.round(diffMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
};

const formatQuotaTooltip = (
  buckets: HostJobToolQuota[],
  nowMs: number,
  tr: (key: any, opts?: any) => string,
): string => {
  const byGroup = new Map<string, HostJobToolQuota[]>();
  for (const bucket of buckets) {
    const key = bucket.group ?? "";
    const list = byGroup.get(key);
    if (list) list.push(bucket);
    else byGroup.set(key, [bucket]);
  }
  const sections: string[] = [];
  for (const [group, list] of byGroup.entries()) {
    const items = list.map((bucket) => {
      const used = Math.max(0, Math.min(100, Math.round(bucket.usedPercent)));
      const reset = formatResetCountdown(bucket.resetsAt, nowMs);
      const usedText = tr("hosts.tools.quotaUsed", { args: [String(used)] });
      const resetText = reset
        ? ` (${tr("hosts.tools.quotaResets", { args: [reset] })})`
        : bucket.resetsAt
          ? ` (${tr("hosts.tools.quotaResetSoon")})`
          : "";
      return `${bucket.label}: ${usedText}${resetText}`;
    });
    sections.push(group ? `${group} — ${items.join(", ")}` : items.join(", "));
  }
  return sections.join(" · ");
};

export default AgentQuotaBar;
