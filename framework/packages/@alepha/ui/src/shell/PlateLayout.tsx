import { useActiveTheme } from "alepha/react/ui";
import type { ReactNode } from "react";

import { cn } from "../core/utils.ts";
import { type PlateFolderTab, PlateFolderTabs } from "./PlateFolderTabs.tsx";
import { type PlateTab, PlateTabBar } from "./PlateTabBar.tsx";

export interface PlateLayoutProps {
  /**
   * The band above the tabs: what this page IS. A title, the two or three
   * facts true on every tab, and the actions that act on the whole thing.
   *
   * A slot rather than props, because there is no shape common to a release's
   * tag and progress bar, a project's reporting period and an enrolled app's
   * address. What the layout owns is the band, not its contents.
   *
   * Optional, and genuinely so since feedback #2095: a page whose plate would
   * only reprint what the breadcrumb leaf already says is better without one.
   * Omitting it also drops the tab bar's top rule, which exists to separate
   * the tabs from the plate and has nothing to separate them from otherwise.
   */
  plate?: ReactNode;
  /**
   * The page's name as its level-one heading, for screen readers only: for a
   * page with no {@link plate}, whose name is on screen in the breadcrumb.
   */
  title?: string;
  tabs: PlateTab[];
  /**
   * The active tab's `key`. For a router-driven bar, the current route name.
   */
  active: string;
  onSelect?: (key: string) => void;
  /**
   * Marks the tab bar for tests. See {@link PlateTabBarProps.testId}.
   */
  tabsTestId?: string;
  /**
   * Small actions at the end of the tab band, on the tabs' line: what
   * applies to the page whichever tab is open, such as an export or an
   * import: small minimal buttons (`size="sm"`), and the page's main
   * action last, as a small primary button.
   */
  tabsActions?: ReactNode;
  /**
   * How the tabs are drawn. Left out, the active theme decides (its `tabs`,
   * `folder` when it says nothing), so an app's pages change together with
   * its theme.
   *
   * `folder` is a band of tiles, the active one opening into the body below
   * it, like a browser's tabs; `pill` is one 40px bar of rounded buttons on
   * the surface of `AppShell`'s slim header (`topbarDense`); `underline` is a
   * plain bottom row with an underline under the active tab, and is never a
   * theme's choice.
   *
   * With `folder` and `pill`, {@link tabsActions} may also carry the page's
   * facts, and takes a line of its own where the two do not fit side by side:
   * above the tiles, which stay on the page they open into, and under the
   * pills.
   */
  tabsVariant?: "underline" | "folder" | "pill";
  /**
   * Leaves the whole band out below `md`, for a page with one view on a
   * phone. In CSS, since the server cannot tell a phone.
   */
  hideBandOnPhone?: boolean;
  /**
   * Whether the layout wraps the body in its own scroll region. Default
   * `true`, which keeps the plate and tab strip fixed while the body scrolls
   * (with `tabIndex={0}` so keyboard users can scroll it).
   *
   * **Warning:** `PlateLayout`'s root uses `overflow-hidden`. Passing
   * `scroll={false}` removes `overflow-y-auto` from the body wrapper, so any
   * child that does not render its own `min-h-0 flex-1 overflow-y-auto`
   * container (or full-height `DataTable`) will be silently clipped at the
   * bottom of the viewport with no scrollbar.
   *
   * On multi-tab layouts, key `scroll` by the active tab (for example,
   * `scroll={!SELF_SCROLLING_TABS.has(activeRoute)}`) rather than hardcoding
   * `scroll={false}`, so only tabs that genuinely own their own scrolling
   * (such as a full-height `DataTable` or a pinned filter bar above an
   * `AccountPage variant="form"`) opt out of `PlateLayout`'s scroller.
   */
  scroll?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * A full-width plate over a tab strip, and a body that scrolls under both.
 *
 * The root container is `flex min-h-0 flex-1 flex-col overflow-hidden`, so the
 * layout owns vertical scrolling by default (`scroll={true}`). Only pass
 * `scroll={false}` for tabs that supply their own bounded scroll container
 * (`min-h-0 flex-1 overflow-y-auto` or a full-height `DataTable`); otherwise
 * overflowing content is clipped at the viewport edge.
 *
 * Distinct from the resource view's left panel and segmented tabs, which is for
 * a page whose identity is one line and whose sections are fields.
 *
 * Deliberately NOT a router: a tab may be a route (`href` on the tab) or a
 * panel swap (`onSelect`), and the layout does not care which.
 */
export const PlateLayout = (props: PlateLayoutProps) => {
  const theme = useActiveTheme();
  const variant = props.tabsVariant ?? theme?.tabs ?? "folder";
  return (
    <div
      className={cn(
        "flex min-h-0 w-full flex-1 flex-col overflow-hidden",
        props.className,
      )}
    >
      <div
        data-slot="plate-band"
        data-tabs={variant}
        data-phone={props.hideBandOnPhone ? "hidden" : undefined}
        className={cn(
          "border-border shrink-0",
          // Under folder tabs the band takes the shell header's fill, so the
          // active tile is the only lit shape in it (#Q6629), and it ends on
          // its own ruled strip (below): `bg-card` under a dense header,
          // `bg-background` under the default one (#Q6849). The underline
          // variant has no tile: it keeps a solid `bg-card`, and takes the
          // band's bottom border. Pill tabs take the slim header's `bg-card`
          // (#Q6660).
          variant === "underline" || variant === "pill"
            ? "bg-card border-b"
            : "bg-background [[data-slot=app-shell-topbar][data-dense]+main_&]:bg-card",
          // A container, so the facts in the bar can give way by its width.
          variant !== "underline" && "@container/plate relative",
          props.hideBandOnPhone && "max-md:hidden",
        )}
      >
        {props.title ? <h1 className="sr-only">{props.title}</h1> : null}
        {props.plate}
        {variant === "pill" ? (
          // Wraps by width: the tabs' own width is their basis, so the actions
          // leave the line exactly when both no longer fit, and the tabs alone
          // on theirs scroll sideways. On a phone the tabs always scroll, so
          // they give way first, and a lone icon stays beside them.
          <div className="flex flex-wrap items-center">
            <PlateFolderTabs
              variant="pill"
              testId={props.tabsTestId}
              // 40px with the band's own bottom line.
              className="h-[calc(2.5rem-1px)] min-w-0 flex-auto max-md:min-w-60 max-md:basis-0"
              tabs={folderTabs(props)}
            />
            {props.tabsActions ? (
              <div
                data-slot="plate-tabs-actions"
                className="flex min-h-[calc(2.5rem-1px)] max-w-full min-w-0 flex-wrap items-center gap-1.5 px-3 empty:hidden max-md:py-1"
              >
                {props.tabsActions}
              </div>
            ) : null}
          </div>
        ) : variant !== "underline" ? (
          // The actions sit beside the strip, never in it: the strip is a
          // `tablist`, which holds tabs only. The row carries the band's bottom
          // line, so the band reads as one. It wraps as the pill bar does, but
          // upwards: the tiles open into what is under them, so it is the
          // actions that take the line above.
          <>
            <div className="flex flex-wrap-reverse items-stretch shadow-[inset_0_-1px_0_0_var(--border)]">
              <PlateFolderTabs
                testId={props.tabsTestId}
                className="min-w-0 flex-auto rounded-none border-x-0 border-t-0 bg-transparent px-4 max-md:min-w-60 max-md:basis-0"
                tabs={folderTabs(props)}
              />
              {props.tabsActions ? (
                // Centred in the row: the strip's own top padding is the
                // tabs', which stand on the band's bottom line.
                <div
                  data-slot="plate-tabs-actions"
                  className="flex min-h-10 max-w-full min-w-0 flex-wrap items-center gap-1.5 px-3 empty:hidden max-md:py-1"
                >
                  {props.tabsActions}
                </div>
              ) : null}
            </div>
            {/*
            A thin strip in the active tile's fill, ruled at its foot: the
            tile opens into it with no seam. The body below takes the page's
            fill, `bg-background`, so the cards inside stand out from it. It
            replaced a body filled grey to match the tile, which made every
            tab a grey page, and then a `bg-card` body, where they did not.
          */}
            <div
              aria-hidden
              data-slot="plate-tabs-strip"
              className="bg-muted h-2 border-b"
            />
          </>
        ) : (
          <div className="flex items-center">
            <div className="min-w-0 flex-1">
              <PlateTabBar
                tabs={props.tabs}
                active={props.active}
                onSelect={props.onSelect}
                testId={props.tabsTestId}
                divided={props.plate !== undefined}
              />
            </div>
            {props.tabsActions ? (
              <div
                data-slot="plate-tabs-actions"
                className="flex shrink-0 items-center gap-1.5 px-3"
              >
                {props.tabsActions}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {props.scroll === false ? (
        // A body that owns its scroll is a page of content under a toolbar of
        // its own. Opaque, never transparent: without a fill the shell behind
        // it shows through. Under folder tabs it takes the page's fill, like the
        // scrolling body below.
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            variant === "underline" ? "bg-card" : "bg-background",
          )}
        >
          {props.children}
        </div>
      ) : (
        // Focusable, so a keyboard can scroll it when nothing inside it takes
        // focus (axe `scrollable-region-focusable`, WCAG 2.1.1).
        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
          tabIndex={0}
          // Folder tabs end on their grey strip, and the body under it takes
          // the page's fill, `bg-background`, with its cards on top. Underline
          // tabs have no tile and keep the flat fill.
          className={cn(
            "focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset",
            variant === "underline" ? "bg-muted" : "bg-background",
          )}
        >
          {props.children}
        </div>
      )}
    </div>
  );
};

const folderTabs = (props: PlateLayoutProps): PlateFolderTab[] =>
  props.tabs.map((tab) => ({
    key: tab.key,
    label: tab.label,
    icon: tab.icon,
    count: tab.count,
    href: tab.href,
    prefetch: tab.prefetch,
    active: tab.key === props.active,
    onSelect:
      tab.href === undefined ? () => props.onSelect?.(tab.key) : undefined,
  }));
