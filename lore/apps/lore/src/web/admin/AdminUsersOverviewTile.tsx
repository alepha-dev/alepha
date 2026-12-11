import { AdminStatTile } from "@alepha/ui/admin";
import type { AdminProjectController } from "@lore/core/api";
import { AlephaError } from "alepha";
import { useAlepha, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { UsersIcon } from "lucide-react";

import { loadAdminOverviewStats } from "./loadAdminOverviewStats.ts";

export interface AdminUsersOverviewTileProps {
  /**
   * The dashboard card's id, the tile's query key.
   */
  id: string;
}

/**
 * Lore's Users dashboard tile backed by the shared `getAdminOverviewStats`
 * action (#Q4966). Keeps the exact copy, tooltip, and `?filters=none` link of
 * `@alepha/ui/admin`'s `AdminUsersTile`.
 */
export const AdminUsersOverviewTile = (props: AdminUsersOverviewTileProps) => {
  const client = useClient<AdminProjectController>();
  const alepha = useAlepha();
  const { tr } = useI18n();

  return (
    <AdminStatTile
      id={props.id}
      label={tr("admin.nav.users", { default: "Users" })}
      icon={<UsersIcon className="size-4" />}
      tooltip={tr("admin.dashboard.usersTooltip", {
        default: "Every account in this realm, disabled ones included.",
      })}
      href="/admin/users?filters=none"
      load={async () => {
        const stats = await loadAdminOverviewStats(alepha, client);
        if (!stats.users) {
          throw new AlephaError("User stats unavailable");
        }
        return {
          value: stats.users.total,
          delta: {
            current: stats.users.signups.current,
            previous: stats.users.signups.previous,
            label: tr("admin.dashboard.usersDelta", {
              default: "Sign-ups, last 7 days vs the 7 before",
            }),
          },
        };
      }}
      note={(loaded) =>
        tr("admin.dashboard.usersSignups", {
          count: loaded.delta?.current ?? 0,
          default: {
            one: "{count} sign-up in 7 days",
            other: "{count} sign-ups in 7 days",
          },
        })
      }
    />
  );
};
