import {
  type AdminDashboardCard,
  adminRouterOptionsAtom,
} from "@alepha/ui/admin";
import type { AdminProjectController } from "@lore/core/api";
import { $hook, $inject, Alepha } from "alepha";
import type { AdminAuditController } from "alepha/api/audits";
import type { AdminUserController } from "alepha/api/users";
import { $client } from "alepha/server/links";

import { AdminConnectedOverviewTile } from "./AdminConnectedOverviewTile.tsx";
import { AdminFailedAuditsOverviewTile } from "./AdminFailedAuditsOverviewTile.tsx";
import { AdminProjectsTile } from "./AdminProjectsTile.tsx";
import { AdminUsersOverviewTile } from "./AdminUsersOverviewTile.tsx";

/**
 * Lore's tiles on the admin dashboard: projects, users, connected users, and
 * failed audits, all backed by the single `getAdminOverviewStats` action
 * (#Q4966) so the dashboard loads in one call instead of seven.
 *
 * A class of its own, listed by the admin module, rather than a field of
 * `LoreAdminRouter`: registering the tiles takes a `$hook`, and a class
 * holding pages must stay a pure controller (`test/pure-controllers.spec.ts`).
 */
export class LoreAdminDashboard {
  protected readonly alepha = $inject(Alepha);
  protected readonly projectApi = $client<AdminProjectController>();
  protected readonly userApi = $client<AdminUserController>();
  protected readonly auditApi = $client<AdminAuditController>();

  /**
   * The instance's projects. `order` below the built-ins' 1000 band, so it
   * leads the grid as an application's tile does.
   */
  public readonly projectsCard: AdminDashboardCard = {
    id: "lore-projects",
    title: "Projects",
    titleKey: "admin.projectsTile.title",
    order: 100,
    can: () => this.projectApi.findProjects.can(),
    render: () => <AdminProjectsTile id="lore-projects" />,
  };

  /**
   * Replaces the framework's built-in tiles with Lore's single-action overview
   * tiles (`builtinDashboardCards: false`), keeping the exact same card ids,
   * order, titles, and action gates.
   */
  protected readonly registerCards = $hook({
    on: "configure",
    handler: () => {
      const options = this.alepha.store.get(adminRouterOptionsAtom) ?? {};
      const cards = options.dashboardCards ?? [];
      const overviewCards: AdminDashboardCard[] = [
        this.projectsCard,
        {
          id: "users",
          title: "Users",
          titleKey: "admin.nav.users",
          order: 1000,
          can: () => this.userApi.getUserStats.can(),
          render: () => <AdminUsersOverviewTile id="users" />,
        },
        {
          id: "connected",
          title: "Connected",
          titleKey: "admin.dashboard.connected",
          order: 1010,
          can: () => this.userApi.getUserStats.can(),
          render: () => <AdminConnectedOverviewTile id="connected" />,
        },
        {
          id: "failed-audits",
          title: "Failed audits",
          titleKey: "admin.dashboard.failedAudits",
          order: 1020,
          can: () => this.auditApi.findAudits.can(),
          render: () => (
            <AdminFailedAuditsOverviewTile
              id="failed-audits"
              alertThreshold={options.failedAuditsAlertThreshold}
            />
          ),
        },
      ];
      const missing = overviewCards.filter(
        (card) => !cards.some((existing) => existing.id === card.id),
      );
      if (missing.length === 0 && options.builtinDashboardCards === false) {
        return;
      }
      this.alepha.store.set(adminRouterOptionsAtom, {
        ...options,
        builtinDashboardCards: false,
        dashboardCards: [...cards, ...missing],
      });
    },
  });
}
