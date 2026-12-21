import type { Atom } from "alepha";
import {
  BellRing,
  KeyRound,
  type LucideIcon,
  Server,
  Settings2,
  Users,
} from "lucide-react";

import type { CapabilityKey } from "../../../../../api/schemas/capabilityKeySchema.ts";
import type { ProjectResource } from "../../../../../api/schemas/projectResourceSchema.ts";
import {
  capabilityOption,
  hasCapability,
} from "../../../helpers/projectCapabilities.ts";
import {
  canInProject,
  type ProjectRankSource,
} from "../../../helpers/projectRank.ts";
import type { ProjectShellContext } from "../capabilityNav.ts";
import { ROUTES_MACHINE } from "../projectViewRoutes.ts";

type ProjectCapabilitySubject = Pick<ProjectResource, "capabilities"> &
  ProjectRankSource;

export interface SettingsTab {
  route: string;
  labelKey: string;
  /**
   * Other routes this tab is lit on: a detail page under a list tab.
   */
  alsoOn?: string[];
  /**
   * An option of the section's capability the tab needs. Absent means the
   * capability alone decides.
   */
  option?: string;
  /**
   * Options of which ANY is enough (#E153). Read instead of `option` when
   * present.
   */
  options?: string[];
  /**
   * A rank permission the tab needs. Not a route guard: the page stays
   * reachable by a link somebody already holds, and every write re-checks.
   */
  requires?: string;
  /**
   * A capability the tab needs besides its section's: a tab one package
   * adds to another's section, such as Ship's Errors tab under Plan
   * (#Q3703), listed only while that capability is on too.
   */
  capability?: CapabilityKey;
  /**
   * The page runs the settings body's full width and height instead of the
   * centred, readable `max-w-6xl` column every page of setting blocks gets.
   * For a page that is one table or matrix wanting the room (Hosts, Ranks).
   * Decided per tab, so the next full-page table cannot widen the others.
   */
  fullWidth?: boolean;
  /**
   * A last say on the project's own state, for a tab no single option or
   * permission decides.
   */
  visible?: (
    project: (ProjectResource & ProjectRankSource) | undefined,
  ) => boolean;
  /**
   * A say from a module's state, for a tab the project row cannot decide
   * (#Q5262: Bots shows only when the project has a machine and an agent
   * account). Read through `get`, never a hook, like a sidebar entry's
   * `available`; the atoms it reads are listed in {@link reads}. Hidden
   * while the caller passes no `get`.
   */
  available?: (
    context: Pick<ProjectShellContext, "get">,
    project: (ProjectResource & ProjectRankSource) | undefined,
  ) => boolean;
  /** The atoms {@link available} reads, so the shell redraws when they move. */
  reads?: Atom<any>[];
}

export interface SettingsSectionDef {
  key: string;
  /**
   * Position in the Settings sidebar, ascending: General 10, Members 20,
   * Notifications 30, Quests 40, Prompts 50, Machines 60, Accounts 70, Bots 80
   * (#Q5612).
   */
  order: number;
  /**
   * The section's name in the Settings sidebar: General, Members,
   * Notifications, Quests, Prompts, Machines, Accounts, Bots (plus Remember).
   */
  labelKey:
    | "project.settings.nav.general"
    | "project.settings.nav.members"
    | "project.settings.nav.notifications"
    | "project.settings.nav.quests"
    | "project.settings.nav.prompts"
    | "project.settings.nav.pipelines"
    | "project.settings.nav.hosts"
    | "project.settings.nav.accounts"
    | "project.settings.nav.bots"
    | "project.settings.nav.remember";
  icon: LucideIcon;
  /**
   * The capability the section belongs to. Listed only while it is on: the
   * master switch lives in General, which is always listed.
   */
  capability?: CapabilityKey;
  tabs: SettingsTab[];
}

/**
 * Project settings, one section per row of the Settings mode sidebar (#Q5603)
 * and one tab per route (#Q2565, folio #F1352).
 *
 * Replaces the second nav rail `ProjectSettings` drew beside the sidebar:
 * sections go in the sidebar, their pages go in tabs, so the list stays
 * short whatever a section grows.
 *
 * These are Core's five; each capability's section is its module's, through
 * `ProjectShellRegistry.registerSettings` (#E75, #Q2624).
 *
 * Feedback has no section: it is an option of Plan (Support, a capability of
 * its own, until #E143), switched in General under Plan's master.
 */
export const CORE_SETTINGS_SECTIONS: SettingsSectionDef[] = [
  {
    key: "general",
    order: 10,
    labelKey: "project.settings.nav.general",
    icon: Settings2,
    tabs: [
      {
        route: "projectSettingsBanner",
        labelKey: "project.settings.tab.details",
      },
      {
        route: "projectSettingsCapabilities",
        labelKey: "project.settings.tab.capabilities",
      },
    ],
  },
  {
    key: "members",
    order: 20,
    labelKey: "project.settings.nav.members",
    icon: Users,
    tabs: [
      {
        route: "projectSettingsMembers",
        labelKey: "project.settings.nav.members",
        // The member list carries emails and full records: a custom rank
        // may leave it out.
        requires: "member:read",
        fullWidth: true,
      },
      {
        route: "projectSettingsRanks",
        labelKey: "project.settings.nav.ranks",
        requires: "rank:manage",
        fullWidth: true,
      },
    ],
  },
  {
    // Core (#Q3892): who is told about what, on which channel. Every member
    // opens it to manage their own notifications.
    key: "notifications",
    order: 30,
    labelKey: "project.settings.nav.notifications",
    icon: BellRing,
    tabs: [
      {
        route: "projectSettingsNotifications",
        labelKey: "project.settings.tab.notifications",
        fullWidth: true,
      },
      {
        route: "projectSettingsNotificationChannels",
        labelKey: "project.settings.tab.notificationChannels",
        requires: "subscription:read",
        fullWidth: true,
      },
    ],
  },
  {
    // Core's since #E166, dedicated section since #Q4935: machines running Bay.
    key: "hosts",
    order: 60,
    labelKey: "project.settings.nav.hosts",
    icon: Server,
    tabs: [
      {
        // The machines running the TypeScript Bay (#Q4951).
        route: "projectSettingsMachines",
        labelKey: "project.settings.nav.machines",
        requires: "machine:read",
        fullWidth: true,
        alsoOn: ROUTES_MACHINE,
      },
    ],
  },
  {
    // Every credential the project deploys, routes and runs agents with
    // (#Q4961, split into its own Settings section in #Q5500).
    key: "accounts",
    order: 70,
    labelKey: "project.settings.nav.accounts",
    icon: KeyRound,
    tabs: [
      {
        route: "projectSettingsAccounts",
        labelKey: "project.settings.nav.accounts",
        requires: "account:read",
        fullWidth: true,
      },
    ],
  },
];

/**
 * The tabs of a section this project and this reader get. Empty means the
 * section is not listed at all: its capability is off.
 */
export const visibleSettingsTabs = (
  section: SettingsSectionDef,
  project: ProjectCapabilitySubject | undefined,
  get?: ProjectShellContext["get"],
): SettingsTab[] => {
  if (section.capability && !hasCapability(project, section.capability)) {
    return [];
  }
  return section.tabs.filter(
    (tab) =>
      (!section.capability ||
        (tab.options
          ? tab.options.some((option) =>
              capabilityOption(project, section.capability!, option),
            )
          : !tab.option ||
            capabilityOption(project, section.capability, tab.option))) &&
      (!tab.requires || canInProject(project, tab.requires)) &&
      (!tab.capability || hasCapability(project, tab.capability)) &&
      (!tab.visible ||
        tab.visible(
          project as (ProjectResource & ProjectRankSource) | undefined,
        )) &&
      (!tab.available ||
        (get !== undefined &&
          tab.available(
            { get },
            project as (ProjectResource & ProjectRankSource) | undefined,
          ))),
  );
};
