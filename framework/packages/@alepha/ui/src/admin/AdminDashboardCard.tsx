import type { ReactNode } from "react";

import type { AdminDashboardTiles } from "./AdminDashboardTiles.tsx";

/**
 * One tile on the admin dashboard.
 *
 * ### Gate on an action, never on a permission
 *
 * `can` mirrors the rule the sidebar already applies to nav entries: a card
 * whose backing module was never registered does not render at all, rather
 * than rendering an error or a misleading zero. Gate on an **action**
 * (`someApi.someAction.can()`), not on a permission name: a permission
 * declared by a page's own `$secure` is granted to a `*` wildcard holder
 * whether or not any controller backs it, so a permission check would leave a
 * card standing over a dead API.
 *
 * `render` owns the tile's whole surface, because a stat tile, a chart and a
 * table of recent rows have nothing useful in common above the card boundary.
 * `title` is not drawn: it names the tile's region for assistive technology.
 *
 * ### Declared in code
 *
 * The built-in cards and `AdminRouterOptions.dashboardCards` together are
 * the dashboard; ids are unique across them (a duplicate throws at startup).
 * Which tiles show and in what order is this code and nothing stored
 * (#Q3667): a card sorts by {@link order} and hides through {@link can}, and
 * `AdminRouterOptions.builtinDashboardCards: false` drops the built-ins.
 */
export interface AdminDashboardCard {
  /**
   * Stable identity, also the React key. Must be unique across the built-in
   * cards and the application's own.
   */
  id: string;

  /**
   * The tile's name, in English: the fallback when `titleKey` is absent or
   * has no translation. It labels the tile's region.
   */
  title: string;

  /**
   * Catalogue key for {@link title}.
   */
  titleKey?: string;

  /**
   * Sort position, ascending. The built-ins take 1000 and up, the same
   * reserved band the built-in nav entries use, so an application's cards
   * lead by default without having to pick a number at all.
   */
  order?: number;

  /**
   * Whether the card renders. Returning `false` removes it entirely.
   * Omitted means always.
   */
  can?: () => boolean;

  /**
   * The tile. Free to fetch its own data: it is mounted only after `can`
   * has already said its backend exists.
   *
   * It receives the built-in tiles, which live in the dashboard's own chunk:
   * the built-in cards draw theirs from it, so the router that declares them
   * never imports one. An application's card can ignore it, or take
   * `AdminStatTile` from it to keep its own entry chunk as light.
   */
  render: (tiles: AdminDashboardTiles) => ReactNode;
}
