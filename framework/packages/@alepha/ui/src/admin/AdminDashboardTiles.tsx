import { AdminConnectedTile } from "./AdminConnectedTile.tsx";
import { AdminFailedAuditsTile } from "./AdminFailedAuditsTile.tsx";
import { AdminStatTile } from "./AdminStatTile.tsx";
import { AdminUsersTile } from "./AdminUsersTile.tsx";

/**
 * The built-in tiles, and the {@link AdminStatTile} an application draws its
 * own with, handed to every card's `render` by `AdminDashboard`.
 *
 * ⚠️ `AdminRouter` imports this file's type and nothing else. It is part of
 * an application's entry chunk, and a tile brings the card, the tooltip and
 * their popup code with it: 130 kB every visitor of the application paid for
 * a console only its administrators open (#Q6704).
 */
export const adminDashboardTiles = {
  AdminUsersTile,
  AdminConnectedTile,
  AdminFailedAuditsTile,
  AdminStatTile,
};

export type AdminDashboardTiles = typeof adminDashboardTiles;
