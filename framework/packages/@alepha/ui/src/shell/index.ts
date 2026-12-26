/**
 * Application shells and their chrome.
 *
 * `$pageNav` declares a page that appears in a shell's sidebar, for an app
 * that hangs its pages off its OWN layout rather than the admin shell's
 * (`$pageAdmin` is the same thing already parented to `AdminRouter`).
 *
 * `AppShell` is the sidebar-and-header frame of an application and `NavShell`
 * the page-tree variant with its `Spotlight` search. `PlateLayout`,
 * `DetailLayout` and `ConfigLayout` frame a page, `AppActions` a toolbar.
 * `ButtonDark`, `ButtonVision`, `ButtonTheme`, `ButtonLanguage`,
 * `ButtonInbox` and `ButtonUser` are the header buttons, and
 * `ButtonSettings` is the account button with language, theme, display mode
 * and colour-blind mode folded into its menu once signed in.
 * `ActionErrorToaster` turns a failed action into a toast.
 * `NotificationChime` plays a notification sound once across the tabs of
 * the origin.
 *
 * @module alepha.ui.shell
 */

export {
  ActionErrorToaster,
  type ActionErrorToasterProps,
} from "./ActionErrorToaster.tsx";
export { $pageNav, type PageNavOptions } from "./$pageNav.tsx";
export { AppActions, type AppActionsProps } from "./AppActions.tsx";
export {
  AppShell,
  type AppShellBreadcrumb,
  type AppShellProps,
  type NavigationProgressOptions,
} from "./AppShell.tsx";
export type {
  NavBadgeTone,
  NavGroup,
  NavItem,
  NavItemAction,
  NavTone,
} from "./appShellNav.tsx";
export { ButtonDark, type ButtonDarkProps } from "./ButtonDark.tsx";
export { ButtonInbox, type ButtonInboxProps } from "./ButtonInbox.tsx";
export { ButtonLanguage, type ButtonLanguageProps } from "./ButtonLanguage.tsx";
export { ButtonSettings, type ButtonSettingsProps } from "./ButtonSettings.tsx";
export type { ButtonSettingsColorModeMenuProps } from "./ButtonSettingsColorModeMenu.tsx";
export type { ButtonSettingsLanguageMenuProps } from "./ButtonSettingsLanguageMenu.tsx";
export type { ButtonSettingsThemeMenuProps } from "./ButtonSettingsThemeMenu.tsx";
export type { ButtonSettingsVisionMenuItemProps } from "./ButtonSettingsVisionMenuItem.tsx";
export { ButtonTheme, type ButtonThemeProps } from "./ButtonTheme.tsx";
export { ButtonUser, type ButtonUserProps } from "./ButtonUser.tsx";
export { ButtonVision, type ButtonVisionProps } from "./ButtonVision.tsx";
export type { ButtonUserAccountMenuItemProps } from "./ButtonUserAccountMenuItem.tsx";
export type { ButtonUserAdminMenuItemProps } from "./ButtonUserAdminMenuItem.tsx";
export type { ButtonUserEmailProps } from "./ButtonUserEmail.tsx";
export type { ButtonUserLogoutMenuItemProps } from "./ButtonUserLogoutMenuItem.tsx";
export {
  ConfigLayout,
  type ConfigLayoutBack,
  type ConfigLayoutProps,
} from "./ConfigLayout.tsx";
export { ConfigSection, type ConfigSectionProps } from "./ConfigSection.tsx";
export {
  DetailAside,
  type DetailAsideProps,
  type DetailAsideRow,
} from "./DetailAside.tsx";
export {
  DetailLayout,
  type DetailLayoutProps,
  type DetailNotFound,
  type DetailTab,
} from "./DetailLayout.tsx";
export { inboxUnreadAtom } from "./inboxUnreadAtom.ts";
export { InboxTabBadge, type InboxTabBadgeProps } from "./InboxTabBadge.tsx";
export { useInboxTabBadge } from "./useInboxTabBadge.ts";
export { navCrumbsAtom } from "./navCrumbsAtom.ts";
export {
  NotificationChime,
  type NotificationChimeClaim,
  type NotificationChimeOptions,
  type NotificationChimePlayOptions,
} from "./NotificationChime.ts";
export {
  type NotificationChimeHandle,
  useNotificationChime,
} from "./useNotificationChime.ts";
export { useNavCrumbs } from "./useNavCrumbs.ts";
export {
  NavigationProgress,
  type NavigationProgressProps,
} from "./NavigationProgress.tsx";
export { NavShell, type NavShellProps } from "./NavShell.tsx";
export { PlateLayout, type PlateLayoutProps } from "./PlateLayout.tsx";
export type { PlateTab } from "./PlateTabBar.tsx";
export {
  SidebarBackHeader,
  type SidebarBackHeaderProps,
} from "./SidebarBackHeader.tsx";
export { SidebarNavAutoClose } from "./SidebarNavAutoClose.tsx";
export { Spotlight, type SpotlightProps } from "./Spotlight.tsx";
export { useDetailTab } from "./useDetailTab.tsx";
