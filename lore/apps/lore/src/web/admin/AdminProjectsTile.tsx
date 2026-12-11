import { AdminStatTile } from "@alepha/ui/admin";
import type { AdminProjectController } from "@lore/core/api";
import { AlephaError } from "alepha";
import { useAlepha, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { FolderKanban } from "lucide-react";

import { loadAdminOverviewStats } from "./loadAdminOverviewStats.ts";

export interface AdminProjectsTileProps {
  /**
   * The dashboard card's id, the tile's query key.
   */
  id: string;
}

/**
 * Lore's dashboard tile: the projects on this instance, archived ones
 * excluded, with a chip comparing projects created in the last 7 whole UTC
 * days with the 7 before.
 *
 * Reads the shared `getAdminOverviewStats` action (#Q4966) so the whole admin
 * dashboard loads in one call instead of seven separate count requests.
 */
export const AdminProjectsTile = (props: AdminProjectsTileProps) => {
  const client = useClient<AdminProjectController>();
  const alepha = useAlepha();
  const { tr } = useI18n();

  return (
    <AdminStatTile
      id={props.id}
      label={tr("admin.projectsTile.title")}
      icon={<FolderKanban className="size-4" />}
      tooltip={tr("admin.projectsTile.tooltip")}
      href="/admin/projects?archived=exclude"
      load={async () => {
        const stats = await loadAdminOverviewStats(alepha, client);
        if (!stats.projects) {
          throw new AlephaError("Project stats unavailable");
        }
        return {
          value: stats.projects.total,
          delta: {
            current: stats.projects.current,
            previous: stats.projects.previous,
            label: tr("admin.projectsTile.delta"),
          },
        };
      }}
      note={(loaded) =>
        tr("admin.projectsTile.note", {
          args: [String(loaded.delta?.current ?? 0)],
        })
      }
    />
  );
};
