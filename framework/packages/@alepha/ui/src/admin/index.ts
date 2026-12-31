/**
 * The back office.
 *
 * `AdminRouter` mounts a dashboard, users, sessions, API keys, jobs,
 * notifications, audits, files, parameters, payments, webhooks and analytics, each page its
 * own lazy chunk, and each hidden when the server does not register its actions
 * or the admin does not hold its permission. `$pageAdmin` adds a page to the same
 * shell. The pages are exported by name too, for an app that routes them itself.
 *
 * The dashboard at `/admin` is a grid of tiles, each a number that opens its
 * list filtered to the same number: Users, Connected and Failed audits ship
 * built in, and an app adds its own with `AdminStatTile` through
 * `AdminRouterOptions.dashboardCards`. Which tiles show, and in what order, is
 * declared in code: each card's `order` and `can`, and
 * `AdminRouterOptions.builtinDashboardCards` to drop the built-in ones.
 *
 * @module alepha.ui.admin
 */

export { $pageAdmin } from "./$pageAdmin.tsx";
export {
  AdminAnalytics,
  type AdminAnalyticsProps,
  type AnalyticsTransport,
} from "./AdminAnalytics.tsx";
export { AdminAudits } from "./AdminAudits.tsx";
export {
  default as AdminDashboard,
  type AdminDashboardProps,
} from "./AdminDashboard.tsx";
export type { AdminDashboardCard } from "./AdminDashboardCard.tsx";
export type { AdminDashboardTiles } from "./AdminDashboardTiles.tsx";
export {
  ADMIN_BUILTIN_DASHBOARD_CARD_IDS,
  adminDashboardCardIdProblem,
  adminDashboardCatalog,
  visibleAdminDashboardCards,
} from "./adminDashboardCards.ts";
export {
  AdminConnectedTile,
  type AdminConnectedTileProps,
} from "./AdminConnectedTile.tsx";
export {
  type AdminDashboardDayWindow,
  adminAuditDayRange,
  adminDashboardDayWindow,
} from "./adminDashboardWindows.ts";
export {
  AdminFailedAuditsTile,
  type AdminFailedAuditsTileProps,
} from "./AdminFailedAuditsTile.tsx";
export { AdminFiles } from "./AdminFiles.tsx";
export {
  AdminStatTile,
  type AdminStatTileDelta,
  type AdminStatTileLoaded,
  type AdminStatTileProps,
  type AdminStatTileResult,
} from "./AdminStatTile.tsx";
export {
  AdminStatTileDeltaChip,
  type AdminStatTileDeltaChipProps,
} from "./AdminStatTileDeltaChip.tsx";
export {
  type AdminStatTileDeltaChange,
  adminStatTileDelta,
  formatAdminStatTileDelta,
} from "./adminStatTileDelta.ts";
export { AdminJobDetail, type AdminJobDetailProps } from "./AdminJobDetail.tsx";
export { AdminJobs } from "./AdminJobs.tsx";
export { AdminKeys } from "./AdminKeys.tsx";
export { AdminBrand, type AdminBrandProps } from "./AdminBrand.tsx";
export { AdminLayout } from "./AdminLayout.tsx";
export { AdminNotifications } from "./AdminNotifications.tsx";
export { AdminPage, type AdminPageProps } from "./AdminPage.tsx";
export {
  AdminParameters,
  type AdminParametersProps,
} from "./AdminParameters.tsx";
export { AdminPayments } from "./AdminPayments.tsx";
export { AdminRouter } from "./AdminRouter.tsx";
export {
  type AdminRouterOptions,
  adminRouterOptionsAtom,
} from "./AdminRouterOptions.tsx";
export { AdminSessions } from "./AdminSessions.tsx";
export {
  AdminUserDetail,
  type AdminUserDetailProps,
} from "./AdminUserDetail.tsx";
export { AdminWebhookDetail } from "./AdminWebhookDetail.tsx";
export { AdminWebhooks } from "./AdminWebhooks.tsx";
export { AdminUsersTile, type AdminUsersTileProps } from "./AdminUsersTile.tsx";
export { AdminUsers, type AdminUsersProps } from "./AdminUsers.tsx";
export { useConfirmedAction } from "./useConfirmedAction.tsx";
export { type DiffLine, type DiffLineType, diffLines } from "./diffLines.ts";
