import * as React from "react";

import { cn } from "../core/utils.ts";

void React;

import { Link, NestedView } from "alepha/react/router";
import { useSidebarState } from "alepha/react/ui";
import type { CSSProperties, ReactNode } from "react";
import { Fragment, useState } from "react";

import { AccountPasswordGuard } from "../account/AccountPasswordGuard.tsx";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../core/Breadcrumb.tsx";
import { DirectionProvider } from "../core/DirectionProvider.tsx";
import { Separator } from "../core/Separator.tsx";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarProvider,
} from "../core/Sidebar.tsx";
import {
  SIDEBAR_RESIZE_DEFAULT_WIDTH,
  SIDEBAR_RESIZE_MAX_WIDTH,
  SIDEBAR_RESIZE_MIN_WIDTH,
  type SidebarResizePreview,
  SidebarResizer,
  type SidebarResizerProps,
} from "../core/SidebarResizer.tsx";
import { Toaster } from "../core/Toaster.tsx";
import { TooltipProvider } from "../core/Tooltip.tsx";
import { DialogProvider } from "../core/useDialog.tsx";
import { useIsMobile } from "../core/useIsMobile.ts";
import {
  ActionErrorToaster,
  type ActionErrorToasterProps,
} from "./ActionErrorToaster.tsx";
import {
  findOpenPath,
  type NavGroup,
  type NavItem,
  renderNavIcon,
  samePath,
} from "./appShellNav.tsx";
import { AppShellSidebarNavItem } from "./AppShellSidebarNavItem.tsx";
import { AppShellStatefulSidebarTrigger } from "./AppShellStatefulSidebarTrigger.tsx";
import {
  NavigationProgress,
  type NavigationProgressOptions,
} from "./NavigationProgress.tsx";
import { SidebarNavAutoClose } from "./SidebarNavAutoClose.tsx";

/**
 * Re-exported: the bar moved to its own module so it can be mounted at an
 * application root, but the option type is part of {@link AppShellProps}
 * and was importable from here first.
 */
export type { NavigationProgressOptions };

export interface AppShellBreadcrumb {
  label: ReactNode;
  href?: string;
  /**
   * Drawn before the label, outside its link: a control of its own, such as
   * a menu button, which must not sit inside an `<a>`.
   */
  before?: ReactNode;
  /**
   * Leave this crumb out while the header is narrow (under 64rem, from `md`
   * up): one the sidebar already names, such as the project's. Never the
   * last crumb.
   */
  optional?: boolean;
}

export interface AppShellProps {
  /**
   * Branding shown at the top of the sidebar.
   */
  brand?: ReactNode;
  /**
   * Sidebar navigation groups.
   */
  nav?: NavGroup[];
  /**
   * Custom body rendered inside the scrolling `<SidebarContent>` in place of
   * {@link nav} groups while keeping `brand`, `footerNav` and `sidebarFooter`
   * in place. `nav` may still be passed alongside it (e.g. for command palette
   * publishing); nothing in the shell renders `nav` while `sidebarContent` is
   * provided.
   *
   * Collapsed to icons (`collapsible="icon"`): the shell does nothing special
   * for a custom body; hide nodes that cannot shrink into the icon rail with
   * the sidebar's `group-data-[collapsible=icon]:hidden` selector.
   *
   * Phone sheet: the slot renders inside the mobile sidebar sheet. Because
   * `SidebarNavAutoClose` only closes the sheet on `<a>` clicks, custom
   * `<button>` rows inside `sidebarContent` that navigate must call
   * `useSidebar().setOpenMobile(false)` (or render a `<Link>` / `<a>`).
   */
  sidebarContent?: ReactNode;
  /**
   * Key identifying the current sidebar body surface (for example, a project
   * sidebar mode such as `"project"`, `"chat"`, `"agents"`, or `"settings"`).
   *
   * When the key changes while {@link navAnimate} is enabled and the sidebar
   * is expanded, the incoming sidebar body slides horizontally according to
   * {@link sidebarTransitionDirection}. Initial mount never animates.
   */
  sidebarContentKey?: string;
  /**
   * Direction of the horizontal slide played when {@link sidebarContentKey}
   * changes:
   * - `"forward"`: incoming body slides in from inline-end (right in LTR,
   *   left in RTL).
   * - `"backward"`: incoming body slides in from inline-start (left in LTR,
   *   right in RTL).
   *
   * Omit (or pass `undefined`) when a key change should swap without motion
   * (such as switching between projects).
   */
  sidebarTransitionDirection?: "forward" | "backward";
  /**
   * Navigation items pinned to the sticky sidebar footer (such as Settings).
   * Participates in accordion open-state tracking and collapses to an icon
   * dropdown like top-level items in {@link nav}.
   */
  footerNav?: NavItem[];
  /**
   * Visual treatment of sidebar navigation rows.
   * - `"default"`: plain icons with a left active indicator bar.
   * - `"tiles"`: outlined icon squircle tiles with a faint tint that fill
   *   solid on the active item, with semantic badge pills, groups set apart
   *   by spacing alone.
   */
  navStyle?: "default" | "tiles";
  /**
   * Extra classes on the sidebar's inner column (for subtle surface accents).
   */
  sidebarClassName?: string;
  /**
   * Extra inline styles on the sidebar's inner column (such as a per-tenant
   * CSS variable).
   */
  sidebarStyle?: CSSProperties;
  /**
   * Keep at most ONE nav group open at a time. Defaults to `true`.
   *
   * Opening a group closes the one that was open beside it, the way an
   * accordion does. Exclusivity is per level, so a nested group opens inside
   * its parent rather than replacing it, and the open branch always runs from
   * the root to the deepest open group.
   *
   * On means the sidebar owns the open state, so `NavItem.defaultOpen` seeds
   * the branch rather than opening a group of its own: the first item asking
   * for it wins, and only when nothing is active. Pass `false` for the older
   * behaviour, where every group keeps its own state and any number can be
   * open at once.
   *
   * ⚠️ Nothing changes in the icon rail. Collapsed to icons a group is a
   * dropdown, and one dropdown at a time is already all a menu can do.
   */
  navAccordion?: boolean;
  /**
   * Slide a nav group open and shut instead of swapping it in. Defaults to
   * `true`.
   *
   * `false` is a snap, not a shorter animation: an app that wants a different
   * duration or curve should style
   * `[data-slot=sidebar-menu-item] [data-state]` rather than turn this off.
   *
   * ⚠️ Honours `prefers-reduced-motion` on its own, so this is not the switch
   * for accessibility. It exists for a shell embedded somewhere that owns its
   * own motion, and for a test that would rather not wait 200ms.
   */
  navAnimate?: boolean;
  /**
   * Which glyph a collapsible nav group carries. Defaults to `"caret"`.
   *
   * - `"caret"` - a chevron that turns a quarter clockwise when the group
   *   opens. One glyph, and the rotation is the state.
   * - `"plusMinus"` - a plus when shut, a minus when open. Two glyphs that
   *   name the two states outright, where a caret only points and leaves the
   *   reader to learn which direction means open.
   *
   * ⚠️ Nothing in the icon rail. Collapsed, a group is a dropdown that opens
   * to the RIGHT, so its chevron is a direction rather than a state and there
   * is no minus that could answer it.
   */
  navToggleIcon?: "caret" | "plusMinus";
  /**
   * Content rendered at the bottom of the sidebar (user menu, etc.).
   */
  sidebarFooter?: ReactNode;
  /**
   * Breadcrumb crumbs (last one is rendered as the current page).
   */
  breadcrumbs?: AppShellBreadcrumb[];
  /**
   * The open section's icon, drawn as its sidebar tile before the
   * breadcrumbs. Not on a phone.
   */
  topbarIcon?: Pick<NavItem, "icon" | "tone">;
  /**
   * Right after the breadcrumbs: a control for the page as a whole, such as
   * a switch between two views of it.
   */
  topbarStart?: ReactNode;
  /**
   * Centred in the header, such as a search bar. Drawn only while the header
   * is at least 48rem wide: give what replaces it below that the
   * `@3xl/topbar:hidden` class, the header being the `topbar` container.
   */
  topbarCenter?: ReactNode;
  /**
   * The slim header: 48px instead of 56px from `md` up (a phone keeps 56px,
   * for thumbs), on the card surface, as `PlateLayout`'s pill tabs are, so the
   * top of the page stands out from the content under it.
   */
  topbarDense?: boolean;
  /**
   * Top-bar right-side content (search, theme toggle, user menu).
   */
  topbarActions?: ReactNode;
  /**
   * A column on the right of the page, beside it rather than over it: the
   * page narrows to make room. Where an app docks a panel that works with
   * the page, such as `AiChatDockSlot` for the assistant.
   */
  aside?: ReactNode;
  /**
   * Layout variant.
   * - `sidebar` (default): sidebar and page sit flush side-by-side.
   * - `inset`: sidebar uses the global background; the page is a rounded card with margin.
   * - `floating`: the page uses the global background; the sidebar is a rounded card with margin.
   */
  variant?: "sidebar" | "floating" | "inset";
  /**
   * When `variant="inset"`, lift the header out of the floating card so it
   * sits on the sidebar background: only the main page becomes the card.
   * Has no effect on other variants.
   */
  headerOutside?: boolean;
  /**
   * Top loading bar shown during route transitions.
   * `true` (default) enables it with default styling, `false` disables it,
   * or pass an options object to customize.
   */
  progress?: boolean | NavigationProgressOptions;
  /**
   * Page content. Defaults to `<NestedView />` (renders the active route).
   */
  children?: ReactNode;
  /**
   * Surface failed `useAction` / `useQuery` calls as a toast (via the
   * `react:action:error` event). `true` (default) enables it, `false`
   * disables it, or pass an options object to configure
   * (see {@link ActionErrorToasterProps}). Ignored when `embedded` (the
   * parent layout owns the toaster).
   */
  actionErrorToaster?: boolean | ActionErrorToasterProps;
  /**
   * When `true`, the shell assumes it is mounted inside an outer provider tree
   * and skips its own `<DirectionProvider>`, `<DialogProvider>` and
   * `<Toaster />` wrappers. Use this when a parent layout already provides
   * them.
   */
  embedded?: boolean;
  /**
   * When `true`, the shell fills its parent container instead of the viewport
   * (`min-h-svh`). Use when a parent layout owns the height (e.g. when a
   * sticky footer sits below the shell).
   */
  fill?: boolean;
  /**
   * Extra classes for the scrolling `<main>` element.
   *
   * Exists so an app can paint its own page surface (Lore stamps a dot
   * texture there) without every other consumer of the shell inheriting it.
   * Layout classes are applied after this, so a caller cannot break the
   * flex/overflow contract described above.
   */
  mainClassName?: string;
  /**
   * Resize the desktop sidebar by dragging its edge, in place of the topbar's
   * collapse button: dragged below `minWidth` it folds to the icon rail, and
   * the rail dragged back out unfolds it. The width is kept in the
   * `alepha-ui` cookie beside the collapsed state. Cmd/Ctrl+B still toggles
   * it, and a phone keeps its sheet and the button that opens it. `true`
   * takes the defaults of {@link SidebarResizer}.
   */
  sidebarResize?:
    | boolean
    | Pick<SidebarResizerProps, "minWidth" | "maxWidth" | "defaultWidth">;
}

/**
 * Standard SaaS layout: collapsible sidebar + topbar with breadcrumbs.
 * Built on shadcn `<Sidebar>` + `<Breadcrumb>`.
 */
export const AppShell = (props: AppShellProps) => {
  const {
    collapsed,
    setCollapsed,
    width: keptWidth,
    setWidth,
  } = useSidebarState();
  const isMobile = useIsMobile();
  const resize = props.sidebarResize
    ? props.sidebarResize === true
      ? {}
      : props.sidebarResize
    : undefined;
  // The sidebar under the pointer while its edge is dragged.
  const [resizing, setResizing] = useState<SidebarResizePreview>();
  const defaultWidth = resize?.defaultWidth ?? SIDEBAR_RESIZE_DEFAULT_WIDTH;
  // The cookie is shared by every shell of the site: a width kept under
  // another shell's bounds is drawn within this one's.
  const width =
    keptWidth === undefined
      ? undefined
      : Math.min(
          resize?.maxWidth ?? SIDEBAR_RESIZE_MAX_WIDTH,
          Math.max(resize?.minWidth ?? SIDEBAR_RESIZE_MIN_WIDTH, keptWidth),
        );
  // Before hydration the kept width is unknown here: the boot script has put
  // it on `<html>` as `--alepha-sidebar-width`.
  const sidebarWidth = resize
    ? resizing
      ? `${resizing.width}px`
      : width !== undefined
        ? `${width}px`
        : `var(--alepha-sidebar-width, ${defaultWidth}px)`
    : undefined;
  const nav = props.nav ?? [];
  const footerNav = props.footerNav ?? [];
  const navStyle = props.navStyle ?? "default";

  // The accordion's one open branch. Held here because exclusivity is a
  // question about SIBLINGS, and no nav item can see its own.
  const navAccordion = props.navAccordion ?? true;
  const navAnimate = props.navAnimate ?? true;
  const navToggleIcon = props.navToggleIcon ?? "caret";
  const allNavGroups =
    footerNav.length > 0 ? [...nav, { items: footerNav }] : nav;
  const wantedOpenPath = findOpenPath(allNavGroups);
  const [openPath, setOpenPath] = useState(wantedOpenPath);
  // Follow the active page. Set during render of THIS component, which is the
  // supported way to react to changed input without a wasted frame; the same
  // pattern a nav item uses for its own state when the accordion is off.
  // Only ever opens: `findOpenPath` returns an empty path when nothing is
  // active and nothing asked for `defaultOpen`, and adopting that would slam
  // the branch shut on every navigation to a top-level page.
  const [lastWanted, setLastWanted] = useState(wantedOpenPath);
  if (!samePath(wantedOpenPath, lastWanted)) {
    setLastWanted(wantedOpenPath);
    if (wantedOpenPath.length > 0) setOpenPath(wantedOpenPath);
  }
  // Directional slide state for sidebar body mode switches (#Q5619).
  // Initial mount starts with `direction: undefined` so SSR/hydration never
  // animates; a subsequent key change adopts `sidebarTransitionDirection`
  // unless `navAnimate` is off or the sidebar is collapsed to the icon rail.
  const [sidebarAnim, setSidebarAnim] = useState<{
    key: string | undefined;
    direction: "forward" | "backward" | undefined;
  }>({
    key: props.sidebarContentKey,
    direction: undefined,
  });
  if (props.sidebarContentKey !== sidebarAnim.key) {
    setSidebarAnim({
      key: props.sidebarContentKey,
      direction:
        navAnimate && (isMobile || !collapsed)
          ? props.sidebarTransitionDirection
          : undefined,
    });
  }
  const variant = props.variant ?? "sidebar";
  const progress = props.progress ?? true;
  const headerOutside = !!props.headerOutside && variant === "inset";

  const headerNode = (
    <header
      data-slot="app-shell-topbar"
      className={cn(
        "flex h-14 shrink-0 items-center gap-2 px-4",
        props.topbarDense && "md:h-12",
        props.topbarCenter && "@container/topbar",
        headerOutside && "bg-sidebar",
        !headerOutside && "border-b",
        !headerOutside && (props.topbarDense ? "bg-card" : "bg-background"),
        // Over a page that opens on folder tabs, the header and the tab band
        // are one surface (#Q6629): no line between them, and a dense header
        // takes the fill of a folder band. Not on a phone, where a page may
        // hide its band.
        !headerOutside &&
          props.fill &&
          props.topbarDense &&
          "md:has-[+main_[data-slot=plate-band][data-tabs=folder]]:bg-background",
        !headerOutside &&
          props.fill &&
          "has-[+main_[data-slot=plate-band][data-tabs=pill]:not([data-phone])]:border-b-transparent md:has-[+main_[data-slot=plate-band][data-tabs=pill]]:border-b-transparent md:has-[+main_[data-slot=plate-tabs-strip]]:border-b-transparent",
      )}
    >
      {/* This bar is one non-wrapping flex line, and on a Lore project page it
          carries the trigger, a separator, the breadcrumbs, a split button,
          the search button and four header icons: about 470px of content in
          373px at phone width. Nothing here used to be marked as the one that
          must survive, so the overflow fell off the RIGHT end and took the
          theme, colour-mode and account controls with it: off-screen, with no
          horizontal scroll to reach them and no menu they collapse into.

          So everything on the row is `shrink-0` with exactly one exception:
          the breadcrumbs, which are the one thing repeated in the page below
          and can therefore afford to give way. They truncate while there is
          still something to read, and below `sm` they are dropped outright
          rather than left as an unreadable sliver. */}
      {/* A resizable sidebar has its edge instead, on desktop: the button
          stays on a phone, where it opens the sheet. */}
      <div className={cn("flex shrink-0 items-center", resize && "md:hidden")}>
        <AppShellStatefulSidebarTrigger />
        <Separator orientation="vertical" className="mx-2" />
      </div>
      <div
        className={cn(
          "flex min-w-0 items-center gap-2",
          props.topbarCenter && "flex-1 basis-0",
        )}
      >
        {props.topbarIcon?.icon ? (
          <span
            aria-hidden
            data-slot="sidebar-nav-tile"
            data-tone={props.topbarIcon.tone ?? "primary"}
            className="flex size-6 shrink-0 items-center justify-center rounded-md max-md:hidden"
          >
            {renderNavIcon(props.topbarIcon.icon, "size-3.5")}
          </span>
        ) : null}
        {props.breadcrumbs && props.breadcrumbs.length > 0 && (
          <Breadcrumb className="min-w-0 overflow-hidden max-sm:hidden">
            {/* `flex-nowrap`: the list wraps by default, and a second line in an
                `h-14` bar is drawn outside it. */}
            <BreadcrumbList className="flex-nowrap">
              {props.breadcrumbs.map((crumb, i) => {
                const last = i === props.breadcrumbs!.length - 1;
                const optional =
                  !last && crumb.optional && "md:@max-5xl/topbar:hidden";
                return (
                  <Fragment key={i}>
                    <BreadcrumbItem className={cn("min-w-0", optional)}>
                      {crumb.before}
                      {last ? (
                        <BreadcrumbPage className="truncate">
                          {crumb.label}
                        </BreadcrumbPage>
                      ) : crumb.href ? (
                        <BreadcrumbLink
                          className="truncate"
                          render={<Link href={crumb.href} />}
                        >
                          {crumb.label}
                        </BreadcrumbLink>
                      ) : (
                        <span className="truncate">{crumb.label}</span>
                      )}
                    </BreadcrumbItem>
                    {!last && (
                      <BreadcrumbSeparator
                        className={cn("shrink-0", optional)}
                      />
                    )}
                  </Fragment>
                );
              })}
            </BreadcrumbList>
          </Breadcrumb>
        )}
        {props.topbarStart}
      </div>
      {/* Centred on the header, not on what is left of it: the two sides grow
          from the same basis, whatever each holds. */}
      {props.topbarCenter ? (
        <div className="hidden w-80 shrink-0 @3xl/topbar:block @5xl/topbar:w-96 @7xl/topbar:w-[30rem]">
          {props.topbarCenter}
        </div>
      ) : (
        <div className="flex-1" />
      )}
      {/* Wrapped rather than spread straight into the header: the actions have
          to be one `shrink-0` unit, and they keep the `gap-2` the header was
          giving them. */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-2",
          props.topbarCenter &&
            "justify-end @3xl/topbar:flex-1 @3xl/topbar:basis-0",
        )}
      >
        {props.topbarActions}
      </div>
    </header>
  );

  const mainNode = (
    // Layout contract for `fill: true` pages:
    //   parent (`h-svh`) → SidebarProvider (`h-full`) → SidebarInset → main
    //   - main is `flex flex-col min-h-0 flex-1` so its children can
    //     claim the leftover height via `flex-1 min-h-0`.
    //   - main itself is `overflow-hidden` (not `overflow-auto`) so the
    //     table's inner `overflow-auto` is the actual scroll surface:
    //     header stays sticky, body scrolls, no page-level scrollbar.
    //   - For non-fill pages there's no height bound, so this collapses
    //     to "scroll whatever overflows" without further config.
    //
    // `relative` is load-bearing in BOTH branches, and it is the whole of
    // #1849: an `overflow` declared on a STATIC element does not clip an
    // absolutely positioned descendant whose containing block resolves above
    // it. Base UI gives every named form control a 1×1 hidden `<input>`
    // styled `position: absolute` with no offsets, so on a page whose fields
    // live inside an inner scroller each of those inputs escaped this `main`,
    // resolved against the positioned `SidebarInset` and pinned the document
    // open at its own static offset: a page that scrolled 1271px into empty
    // background beneath a shell that had not moved. Positioning `main` makes
    // its overflow bound real, whatever a page renders inside it.
    <main
      className={cn(
        props.mainClassName,
        "relative",
        props.fill
          ? "flex min-h-0 flex-1 flex-col overflow-hidden"
          : "flex-1 overflow-auto",
      )}
    >
      {props.children ?? <NestedView />}
    </main>
  );
  const sidebarBody =
    props.sidebarContent ??
    nav.map((group, gi) => (
      <SidebarGroup key={gi}>
        {group.label && <SidebarGroupLabel>{group.label}</SidebarGroupLabel>}
        <SidebarGroupContent>
          <SidebarMenu>
            {group.items.map((item, ii) => (
              <AppShellSidebarNavItem
                key={item.href ?? `${gi}-${ii}`}
                item={item}
                path={[gi, ii]}
                accordion={navAccordion ? { openPath, setOpenPath } : undefined}
                animate={navAnimate}
                toggleIcon={navToggleIcon}
                navStyle={navStyle}
              />
            ))}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    ));

  const renderBody = () => (
    <>
      {progress !== false && (
        <NavigationProgress {...(progress === true ? {} : progress)} />
      )}
      <SidebarProvider
        open={resizing ? resizing.open : !collapsed}
        onOpenChange={(o: boolean) => setCollapsed(!o)}
        data-sidebar-resizing={resizing ? "" : undefined}
        style={
          sidebarWidth
            ? ({ "--sidebar-width": sidebarWidth } as CSSProperties)
            : undefined
        }
        // `fill` = a parent owns the height (e.g. a full-width banner above
        // the shell). The desktop sidebar is `fixed inset-y-0 h-svh` (pinned
        // to the VIEWPORT), so it would overlap whatever sits above the
        // shell; re-anchor it to this wrapper instead (absolute within the
        // now-relative provider, height from the wrapper). The arbitrary
        // selectors out-specify the base `.fixed`/`.h-svh` utilities.
        className={
          props.fill
            ? "relative h-full min-h-0 [&_[data-slot=sidebar-container]]:absolute [&_[data-slot=sidebar-container]]:h-auto"
            : undefined
        }
      >
        <Sidebar
          collapsible="icon"
          variant={variant}
          edge={
            resize ? (
              <SidebarResizer
                {...resize}
                width={width ?? defaultWidth}
                onWidth={setWidth}
                onPreview={setResizing}
              />
            ) : undefined
          }
        >
          <div
            data-nav-style={navStyle}
            className={cn(
              "relative flex size-full min-h-0 flex-col",
              navStyle === "tiles" && "overflow-hidden rounded-lg",
              props.sidebarClassName,
            )}
            style={props.sidebarStyle}
          >
            {/* Wraps the WHOLE sidebar, brand slot and footer included, because
                the links that leave this sheet are not only the nav items - the
                project switcher lives in `brand` and each app puts its own
                links in `sidebarFooter`. */}
            <SidebarNavAutoClose>
              <SidebarHeader className="relative z-10">
                {props.brand}
              </SidebarHeader>
              <SidebarContent
                className={cn(
                  "relative z-10",
                  props.sidebarContentKey !== undefined && "overflow-x-hidden",
                )}
              >
                {props.sidebarContentKey !== undefined ? (
                  <div
                    key={props.sidebarContentKey}
                    data-slot="sidebar-content-body"
                    data-sidebar-transition={sidebarAnim.direction}
                    onAnimationEnd={(event) => {
                      if (
                        event.target === event.currentTarget &&
                        sidebarAnim.direction !== undefined
                      ) {
                        setSidebarAnim((prev) =>
                          prev.direction !== undefined
                            ? { ...prev, direction: undefined }
                            : prev,
                        );
                      }
                    }}
                    className="flex min-h-0 flex-1 flex-col"
                  >
                    {sidebarBody}
                  </div>
                ) : (
                  sidebarBody
                )}
              </SidebarContent>
              {(footerNav.length > 0 || props.sidebarFooter) && (
                <SidebarFooter
                  className={cn(
                    "relative z-10",
                    footerNav.length > 0 &&
                      "border-sidebar-border/60 no-scrollbar max-h-[50%] overflow-y-auto border-t bg-black/[0.02] dark:bg-black/20",
                  )}
                >
                  {footerNav.length > 0 && (
                    <SidebarMenu>
                      {footerNav.map((item, ii) => (
                        <AppShellSidebarNavItem
                          key={item.href ?? `footer-${ii}`}
                          item={item}
                          path={[nav.length, ii]}
                          accordion={
                            navAccordion ? { openPath, setOpenPath } : undefined
                          }
                          animate={navAnimate}
                          toggleIcon={navToggleIcon}
                          navStyle={navStyle}
                        />
                      ))}
                    </SidebarMenu>
                  )}
                  {props.sidebarFooter}
                </SidebarFooter>
              )}
            </SidebarNavAutoClose>
          </div>
        </Sidebar>
        {headerOutside ? (
          <div className="bg-sidebar flex min-w-0 flex-1 flex-col">
            {headerNode}
            <div className="bg-background m-2 mt-0 flex flex-1 flex-col overflow-hidden rounded-xl border shadow-sm">
              {mainNode}
            </div>
          </div>
        ) : (
          <SidebarInset
            className={
              variant === "inset"
                ? "border md:peer-data-[variant=inset]:overflow-hidden"
                : undefined
            }
          >
            {headerNode}
            {mainNode}
          </SidebarInset>
        )}
        {props.aside}
      </SidebarProvider>
    </>
  );

  if (props.embedded) {
    return renderBody();
  }

  const errorToaster = props.actionErrorToaster ?? true;

  return (
    <DirectionProvider>
      <DialogProvider>
        <TooltipProvider>
          {renderBody()}
          <Toaster />
          {errorToaster !== false && (
            <ActionErrorToaster
              {...(typeof errorToaster === "object" ? errorToaster : {})}
            />
          )}
          {/* A temporary password an admin set is replaced before the app
            is used. Mounted nowhere before, so the mark was stored and never
            enforced. An embedded shell leaves it to the layout around it. */}
          <AccountPasswordGuard />
        </TooltipProvider>
      </DialogProvider>
    </DirectionProvider>
  );
};
