import { adminDashboardDayWindow, AdminStatTile } from "@alepha/ui/admin";
import type { AdminProjectController } from "@lore/core/api";
import { AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { useAlepha, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ShieldAlert } from "lucide-react";

import { loadAdminOverviewStats } from "./loadAdminOverviewStats.ts";

export interface AdminFailedAuditsOverviewTileProps {
  /**
   * The dashboard card's id, the tile's query key.
   */
  id: string;

  /**
   * The tile turns warning-coloured above this many failures in the window.
   *
   * @default 10
   */
  alertThreshold?: number;
}

/**
 * Lore's Failed audits dashboard tile backed by the shared
 * `getAdminOverviewStats` action (#Q4966). Keeps the exact copy, tooltip,
 * alert threshold, and day-range link of `@alepha/ui/admin`'s
 * `AdminFailedAuditsTile`.
 */
export const AdminFailedAuditsOverviewTile = (
  props: AdminFailedAuditsOverviewTileProps,
) => {
  const client = useClient<AdminProjectController>();
  const alepha = useAlepha();
  const { tr } = useI18n();
  const threshold = props.alertThreshold ?? 10;
  const days = adminDashboardDayWindow(
    alepha.inject(DateTimeProvider).nowMillis(),
    7,
  );

  return (
    <AdminStatTile
      id={props.id}
      label={tr("admin.dashboard.failedAudits", {
        default: "Failed audits",
      })}
      icon={<ShieldAlert className="size-4" />}
      tooltip={tr("admin.dashboard.failedAuditsTooltip", {
        default:
          "Audits of every type that failed (wrong password or code, blocked or rate-limited attempts, and the app's own failures), over the last 7 days in UTC. A lockout writes two.",
      })}
      note={tr("admin.dashboard.failedAuditsNote", {
        default: "Last 7 days, UTC.",
      })}
      previousLabel={tr("admin.dashboard.failedAuditsDelta", {
        default: "Last 7 days vs the 7 before",
      })}
      href={`/admin/audits?status=failed&createdAt=${days.from},${days.to}`}
      alert={(value) => value > threshold}
      load={async () => {
        const stats = await loadAdminOverviewStats(alepha, client);
        if (!stats.failedAudits) {
          throw new AlephaError("Failed audit stats unavailable");
        }
        return {
          value: stats.failedAudits.current,
          previous: stats.failedAudits.previous,
        };
      }}
    />
  );
};
