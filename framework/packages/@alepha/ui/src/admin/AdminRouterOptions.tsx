import { $atom, z } from "alepha";
import type { ReactNode } from "react";

import type { NavGroup } from "../shell/appShellNav.tsx";
import type { AdminDashboardCard } from "./AdminDashboardCard.tsx";
import { adminDashboardCardIdProblem } from "./adminDashboardCards.ts";
import type { AdminParametersProps } from "./AdminParameters.tsx";
import type { AdminUserDetailProps } from "./AdminUserDetail.tsx";
import type { AdminUsersProps } from "./AdminUsers.tsx";

/**
 * Everything an application can change about `AdminRouter` without writing
 * its own.
 *
 * The seam is deliberately narrow: chrome slots plus the props of the three
 * pages that accept props. An application wanting different URLs, different
 * page composition or a different shell writes its own router, the same
 * trade `AuthRouter` documents.
 */
export interface AdminRouterOptions {
  /**
   * Sidebar header. Lore's back-arrow-plus-title and shop's Poinçon are both
   * just this.
   *
   * ⚠️ **It must handle the sidebar collapsing to an icon rail itself.**
   * `SidebarHeader` renders this node as given, at whatever width it asks for,
   * while the rail around it shrinks to about one icon, so a title with no
   * opinion about the collapsed state wraps, takes the header's height with
   * it, and overlaps the collapse toggle. Both apps have hit this.
   *
   * Tailwind exposes the state as a group data attribute, the same hook the
   * nav items use to drop their labels:
   *
   * ```tsx
   * brand: (
   *   <div className="flex items-center gap-3 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:px-0">
   *     <Mark className="shrink-0" />
   *     <span className="group-data-[collapsible=icon]:hidden">My App</span>
   *   </div>
   * )
   * ```
   *
   * Keep whatever reads as an icon, hide the words.
   */
  brand?: ReactNode;

  /**
   * Replaces the default language / dark-mode / account cluster entirely when
   * set. Supply the whole cluster, not an addition to it.
   *
   * The ⌘K search affordance is not part of the cluster and always renders:
   * the Spotlight state it opens lives inside the layout, where no
   * replacement cluster could reach it.
   */
  topbarActions?: ReactNode;

  /**
   * Extra class(es) merged onto the shell's root element.
   *
   * Exists for applications whose `/admin` lives inside a document they do
   * not fully own: a host page that paints fixed overlays over the viewport,
   * or hardcodes a theme class on `<html>`, and that need one stable hook to
   * fence the console off from that chrome. Styling inside the shell does not
   * go through this; components carry their own classes.
   */
  className?: string;

  /**
   * Set `false` to keep the shell from mounting `<ColorScheme />`.
   *
   * The shell mounts it because `/admin` is normally not a child of the
   * application's own layout, so nothing else would apply the dark-mode
   * atom's class to `<html>`. An application whose host document owns that
   * class itself (a hardcoded `<html class="dark">`, a theme manager of its
   * own) turns this off so entering `/admin` cannot rewrite the document's
   * theme underneath the rest of the app.
   *
   * @default true
   */
  colorScheme?: boolean;

  /**
   * Nav groups appended after the route-derived ones, for entries that map to
   * no route. Forwarded to `NavShell`'s own `extraNav`.
   */
  extraNav?: NavGroup[];

  /**
   * Cards appended to the dashboard after the built-in ones.
   *
   * Each carries its own `can` gate, so a card is responsible for saying when
   * it should not render: the dashboard never guesses on a card's behalf.
   *
   * The built-in cards (Users, Connected, Failed audits) sit at `order`
   * 1000 and up, so a card declaring no `order` leads the dashboard. The
   * tiles and their order are this code: nothing an admin edits or stores.
   */
  dashboardCards?: AdminDashboardCard[];

  /**
   * Whether the dashboard shows the built-in cards (Users, Connected, Failed
   * audits) beside {@link dashboardCards}. `false` leaves an application's
   * own tiles only.
   *
   * @default true
   */
  builtinDashboardCards?: boolean;

  /**
   * The Failed audits tile turns warning-coloured above this many failures
   * in its 7 days. A lockout writes two audit rows, so a handful is normal.
   *
   * @default 10
   */
  failedAuditsAlertThreshold?: number;

  /**
   * Route name the shell's "leave admin" affordance pushes.
   *
   * @default "home"
   */
  homeRouteName?: string;

  /**
   * Route name the shell's sign-in affordance pushes.
   *
   * `login` is the conventional name because `AuthRouter` mounts a page by
   * that name. This option exists for applications that mount their own auth
   * routes under a different name instead of `AuthRouter`.
   *
   * ⚠️ **It answers one surface, not the router.** This is the button in the
   * admin account menu; where the ROUTER sends somebody whose session expired
   * on a guarded page is `loginRoutesAtom` (`alepha/react/router`), and the
   * two are set separately on purpose. This option cannot serve both: it says
   * which route, and the router's question is which route FOR WHICH PART OF
   * THE APPLICATION - a prefix the admin shell does not know, since it is
   * mounted at a path the application chose. The framework could not read it
   * either way round, because it does not import this package.
   *
   * An application with two doors sets both, naming the same route here as
   * its `/admin` prefix names there.
   *
   * @default "login"
   */
  loginRouteName?: string;

  /**
   * Props forwarded to the three pages that accept them, keyed by page.
   *
   * Each entry reuses that component's own exported props interface rather
   * than restating its fields, so a prop added to `AdminUsers` is passable the
   * day it exists.
   */
  pages?: {
    users?: AdminUsersProps;
    userDetail?: AdminUserDetailProps;
    parameters?: AdminParametersProps;
  };
}

/**
 * Boot-time configuration for {@link AdminRouter}, following the
 * `linkOptionsAtom` / `oauthOptions` / `mcpStreamableHttpOptions` pattern:
 * the application calls `alepha.set(adminRouterOptionsAtom, { … })` once,
 * before start.
 *
 * The schema is a `z.custom` passthrough because the value carries React
 * nodes and component references, whose shape TypeScript already owns: the
 * exact case `z.custom`'s own documentation names. Nothing here crosses a
 * trust boundary: it is written by the application at boot and read only by
 * the admin shell.
 *
 * Being boot-configured also keeps it out of the SSR payload.
 * `StateManager.exportAtoms()` reads scope `"current"`, so it sees
 * request-scoped writes only and never an atom set on the app store, which
 * matters here, because a `ReactNode` would not survive JSON serialization.
 */
export const adminRouterOptionsAtom = $atom({
  name: "alepha.ui.admin.router.options",
  description: "Chrome slots and per-page props for the admin router.",
  // Card ids are checked here, where the application sets its options
  // (before `start`), so a duplicate fails the app at startup rather than on
  // the first visit to `/admin`.
  schema: z.custom<AdminRouterOptions>().superRefine((options, ctx) => {
    const message = adminDashboardCardIdProblem(
      options?.dashboardCards ?? [],
      options?.builtinDashboardCards === false ? [] : undefined,
    );
    if (message) {
      ctx.addIssue({ code: "custom", message });
    }
  }),
  default: {} satisfies AdminRouterOptions,
});
