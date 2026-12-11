import { AdminStatTile } from "@alepha/ui/admin";
import type { AdminProjectController } from "@lore/core/api";
import { AlephaError } from "alepha";
import { useAlepha, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { UserCheck } from "lucide-react";

import { loadAdminOverviewStats } from "./loadAdminOverviewStats.ts";

export interface AdminConnectedOverviewTileProps {
  /**
   * The dashboard card's id, the tile's query key.
   */
  id: string;
}

/**
 * Lore's Connected dashboard tile backed by the shared `getAdminOverviewStats`
 * action (#Q4966). Keeps the exact copy, tooltip, and `?active=24` link of
 * `@alepha/ui/admin`'s `AdminConnectedTile`.
 */
export const AdminConnectedOverviewTile = (
  props: AdminConnectedOverviewTileProps,
) => {
  const client = useClient<AdminProjectController>();
  const alepha = useAlepha();
  const { tr } = useI18n();

  return (
    <AdminStatTile
      id={props.id}
      label={tr("admin.dashboard.connected", { default: "Connected" })}
      icon={<UserCheck className="size-4" />}
      tooltip={tr("admin.dashboard.connectedTooltip", {
        default:
          "Distinct users who signed in or refreshed a session in the last 24 hours, API keys not included.",
      })}
      note={tr("admin.dashboard.connectedNote", {
        default: "Signed in or refreshed in the last 24 hours.",
      })}
      href="/admin/users?active=24"
      load={async () => {
        const stats = await loadAdminOverviewStats(alepha, client);
        if (!stats.users) {
          throw new AlephaError("Connected user stats unavailable");
        }
        return stats.users.connected;
      }}
    />
  );
};
