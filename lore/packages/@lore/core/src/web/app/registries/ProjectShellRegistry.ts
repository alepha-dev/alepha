import { AlephaError, type Atom } from "alepha";
import { Cog, FolderKanban } from "lucide-react";
import type { ComponentType } from "react";

import {
  CAPABILITY_KEYS,
  type CapabilityKey,
} from "../../../api/schemas/capabilityKeySchema.ts";
import type { ProjectResource } from "../../../api/schemas/projectResourceSchema.ts";
import type { ProjectNavEntry } from "../atoms/projectNavAtom.ts";
import {
  type CapabilityNavEntry,
  CORE_NAV,
  type ProjectShellContext,
} from "../components/project/capabilityNav.ts";
import { ROUTES_SETTINGS } from "../components/project/projectViewRoutes.ts";
import {
  CORE_SETTINGS_SECTIONS,
  type SettingsSectionDef,
  type SettingsTab,
} from "../components/project/settings/projectSettingsSections.ts";
import { capabilityRegistry } from "../helpers/capabilityRegistry.ts";
import {
  capabilityOption,
  hasCapability,
} from "../helpers/projectCapabilities.ts";
import {
  canInProject,
  type ProjectRankSource,
} from "../helpers/projectRank.ts";

/**
 * The project shell's chrome, as each module declares it (#E75, #Q2624): the
 * sidebar's entries and badges, the Settings sections, the header's create
 * menu, the breadcrumb leaves and the aside pane beside the page.
 *
 * `ProjectView` is core and names no module: it asks this registry. Work,
 * Knowledge and Deploy register from their shell service's constructor
 * (`WorkShell`, `KnowledgeShell`, `DeployShell`), listed in the web module's
 * services because nothing injects them.
 *
 * ⚠️ A badge, an `available` predicate or a breadcrumb reads module state
 * through `ProjectShellContext.get`, never through a hook: the registered
 * entries are called in a loop, and a hook in a loop breaks the rules of
 * hooks. Each declares the atoms it reads in `reads`, and the shell
 * subscribes to all of them once (`useAtomsVersion`).
 */
export class ProjectShellRegistry {
  protected readonly nav = new Map<CapabilityKey, CapabilityNavEntry[]>();
  protected readonly extensions = new Map<
    CapabilityKey,
    CapabilityNavEntry[]
  >();
  // Copies, tabs included: `registerSettingsTab` appends to a section, and
  // core's are module constants every container shares (#Q4059).
  protected readonly sections: SettingsSectionDef[] =
    CORE_SETTINGS_SECTIONS.map((section) => ({
      ...section,
      tabs: [...section.tabs],
    }));
  protected readonly creates: ProjectCreateItem[] = [];
  protected readonly crumbs: ProjectCrumbContribution[] = [];
  protected readonly asides: ProjectAsideContribution[] = [];
  protected readonly headerControls: ProjectHeaderControlContribution[] = [];
  protected readonly palette: ProjectPaletteContribution[] = [];
  protected readonly headerSubtitles: ProjectHeaderSubtitleContribution[] = [];
  protected readonly modes: ProjectModeContribution[] = [
    {
      key: PROJECT_MODE_KEY,
      labelKey: "project.mode.project",
      icon: FolderKanban,
      order: 0,
      landingRoute: "projectDashboard",
      activeOn: () => false,
      enabled: () => true,
    },
    {
      key: SETTINGS_MODE_KEY,
      labelKey: "project.menu.settings",
      icon: Cog,
      order: 100,
      segment: false,
      landingRoute: "projectSettingsBanner",
      activeOn: (routeName) =>
        Boolean(this.findSettingsTab(routeName)) ||
        ROUTES_SETTINGS.has(routeName),
      enabled: () => true,
    },
  ];

  public registerNav(
    capability: CapabilityKey,
    entries: CapabilityNavEntry[],
  ): void {
    if (this.nav.has(capability)) {
      throw new AlephaError(
        `Sidebar entries for '${capability}' are registered twice`,
      );
    }
    this.nav.set(capability, entries);
  }

  /**
   * Entries a SECOND module adds under a capability another module owns
   * (#E153, decision 66): `@lore/plan-requirements` adds Requirements under
   * Plan, whose entries `WorkShell` registered. Appended after the owner's
   * entries whatever order the two shells are constructed in, and placed by
   * their `order` like any other. {@link registerNav} keeps refusing a second
   * registration: extending is the one way in, and it names itself.
   */
  public extendNav(
    capability: CapabilityKey,
    entries: CapabilityNavEntry[],
  ): void {
    const existing = this.extensions.get(capability) ?? [];
    for (const entry of entries) {
      if (
        existing.some((it) => it.route === entry.route) ||
        this.nav.get(capability)?.some((it) => it.route === entry.route)
      ) {
        throw new AlephaError(
          `Sidebar entry '${entry.route}' is registered twice under '${capability}'`,
        );
      }
    }
    this.extensions.set(capability, [...existing, ...entries]);
  }

  public registerSettings(section: SettingsSectionDef): void {
    if (this.sections.some((it) => it.key === section.key)) {
      throw new AlephaError(
        `Settings section '${section.key}' is registered twice`,
      );
    }
    this.sections.push(section);
    this.sections.sort((a, b) => a.order - b.order);
  }

  public registerCreate(item: ProjectCreateItem): void {
    if (this.creates.some((it) => it.key === item.key)) {
      throw new AlephaError(`Create item '${item.key}' is registered twice`);
    }
    this.creates.push(item);
    this.creates.sort((a, b) => a.order - b.order);
  }

  public registerCrumb(crumb: ProjectCrumbContribution): void {
    this.crumbs.push(crumb);
    this.crumbs.sort((a, b) => a.order - b.order);
  }

  public registerAside(aside: ProjectAsideContribution): void {
    this.asides.push(aside);
  }

  public registerHeaderControl(
    control: ProjectHeaderControlContribution,
  ): void {
    this.headerControls.push(control);
  }

  /**
   * Palette rows that are not sidebar entries: Deploy's instances, one row
   * per deployed copy.
   */
  public registerPalette(contribution: ProjectPaletteContribution): void {
    this.palette.push(contribution);
  }

  public paletteContributions(): ProjectPaletteContribution[] {
    return this.palette;
  }

  /**
   * Register a small muted subtitle rendered below the project name in the
   * sidebar header (e.g. `@lore/plan`'s latest released version, #Q5709).
   */
  public registerHeaderSubtitle(
    contribution: ProjectHeaderSubtitleContribution,
  ): void {
    this.headerSubtitles.push(contribution);
    this.headerSubtitles.sort((a, b) => a.order - b.order);
  }

  /**
   * First non-empty header subtitle contributed for `project`, or `undefined`
   * when none applies (#Q5709).
   */
  public headerSubtitleFor(
    project: ShellProject,
    context: ProjectShellContext,
  ): string | undefined {
    for (const entry of this.headerSubtitles) {
      const value = entry.subtitle(project, context);
      if (value) return value;
    }
    return undefined;
  }

  /**
   * Register a sidebar mode (such as Chat or Agents, #Q5577). Core registers
   * the built-in `"project"` mode; feature modules register theirs from their
   * shell service without core importing them.
   */
  public registerMode(mode: ProjectModeContribution): void {
    if (this.modes.some((it) => it.key === mode.key)) {
      throw new AlephaError(`Sidebar mode '${mode.key}' is registered twice`);
    }
    this.modes.push(mode);
    this.modes.sort((a, b) => a.order - b.order);
  }

  /**
   * Segment modes offered in the mode switch for this project and reader, in
   * declared `order`. Non-segment modes (such as Settings, entered through the
   * project block's cog, #Q5603) are excluded here while still resolved by
   * {@link modeFor}.
   */
  public offeredModes(
    project: ShellProject,
    context: ProjectShellContext,
  ): ProjectModeContribution[] {
    return this.modes.filter(
      (mode) => mode.segment !== false && mode.enabled(project, context),
    );
  }

  /**
   * Active mode derived purely from the current route name. Settings routes
   * resolve to `SETTINGS_MODE_KEY` (#Q5603); any route not matched by a
   * registered mode falls back to Project.
   */
  public modeFor(routeName: string): ProjectModeContribution {
    const matched = this.modes.find(
      (mode) => mode.key !== PROJECT_MODE_KEY && mode.activeOn(routeName),
    );
    return (
      matched ??
      this.modes.find((mode) => mode.key === PROJECT_MODE_KEY) ??
      this.modes[0]!
    );
  }

  /**
   * A tab a module adds to a section it does not own (#Q3703): Ship's Errors
   * tab under Plan. Appended after the section's own tabs; a section that is
   * not registered (its package is not loaded) takes nothing.
   */
  public registerSettingsTab(sectionKey: string, tab: SettingsTab): void {
    const section = this.sections.find((it) => it.key === sectionKey);
    if (!section) return;
    if (section.tabs.some((it) => it.route === tab.route)) {
      throw new AlephaError(
        `Settings tab '${tab.route}' is registered twice in '${sectionKey}'`,
      );
    }
    section.tabs.push(tab);
  }

  /**
   * Every sidebar entry a capability declares, on or off.
   */
  public navOf(capability: CapabilityKey): CapabilityNavEntry[] {
    return [
      ...(this.nav.get(capability) ?? []),
      ...(this.extensions.get(capability) ?? []),
    ];
  }

  /**
   * What the sidebar offers this project and this reader: Core's entries,
   * then each capability's in declaration order, narrowed by the option it
   * hangs off, its own `available` and the reader's rank.
   *
   * Declaration order, not the order the rows came back in: a project's
   * sidebar must not depend on which capability was turned on first.
   *
   * ⚠️ The rank is the last filter, applied to the SAME computation the
   * palette reads through `projectNavAtom`. A second map would be a second
   * answer. An entry leading to a 403 is worse than no entry; never
   * enforcement, though: the page's own loader refuses too.
   */
  public offeredNav(
    project: ShellProject,
    context: ProjectShellContext,
  ): CapabilityNavEntry[] {
    return [
      ...CORE_NAV.filter(
        (entry) =>
          !entry.capability || hasCapability(project, entry.capability),
      ),
      ...CAPABILITY_KEYS.flatMap((key) =>
        hasCapability(project, key)
          ? this.navOf(key).filter(
              (entry) =>
                (!entry.option ||
                  capabilityOption(project, key, entry.option)) &&
                (!entry.available || entry.available(context)),
            )
          : [],
      ),
    ].filter(
      (entry) => !entry.permission || canInProject(project, entry.permission),
    );
  }

  /**
   * The options that add or remove a sidebar entry, per capability: every
   * `option` an entry hangs off, in declaration order, without repeats.
   *
   * Settings > General > Capabilities shows these under their master switch,
   * and each capability's own settings page shows every OTHER option
   * (#Q2565). Derived rather than listed, so a new entry that hangs off an
   * option moves that option's switch to General by itself.
   */
  public navOptions(capability: CapabilityKey): string[] {
    return [
      ...new Set(
        this.navOf(capability).flatMap((entry) =>
          entry.option ? [entry.option] : [],
        ),
      ),
    ];
  }

  /**
   * The options a capability's own settings page shows: every option it
   * declares except the ones that add a sidebar entry, which General shows.
   */
  public settingsOptions(capability: CapabilityKey): string[] {
    const onNav = this.navOptions(capability);
    return (
      capabilityRegistry
        .all()
        .find((it) => it.key === capability)
        ?.options.map((option) => option.key)
        .filter((option) => !onNav.includes(option)) ?? []
    );
  }

  public settingsSections(): SettingsSectionDef[] {
    return this.sections;
  }

  /**
   * The section a settings route belongs to, and the tab it lights.
   */
  public findSettingsTab(
    routeName: string,
  ): { section: SettingsSectionDef; tab: SettingsTab } | undefined {
    for (const section of this.sections) {
      for (const tab of section.tabs) {
        if (tab.route === routeName || tab.alsoOn?.includes(routeName)) {
          return { section, tab };
        }
      }
    }
    return undefined;
  }

  /**
   * The rows this reader is offered.
   */
  public offeredCreates(
    project: ShellProject,
    context: Pick<ProjectShellContext, "get">,
  ): ProjectCreateItem[] {
    return this.creates.filter((item) => item.enabled(project, context));
  }

  public crumbContributions(): ProjectCrumbContribution[] {
    return this.crumbs;
  }

  /**
   * The pane a route draws beside its page, if any.
   */
  public asideFor(routeName: string): ProjectAsideContribution | undefined {
    return this.asides.find((it) => it.routes.includes(routeName));
  }

  /**
   * The control a route puts in the header after the breadcrumb, if any.
   */
  public headerControlFor(
    routeName: string,
  ): ProjectHeaderControlContribution | undefined {
    return this.headerControls.find((it) => it.routes.includes(routeName));
  }

  /**
   * Every atom a registered badge, predicate or breadcrumb reads: what the
   * shell subscribes to, so a count landing re-renders the sidebar.
   */
  public reads(): Atom<any>[] {
    return [
      ...new Set([
        ...[...this.nav.values(), ...this.extensions.values()]
          .flat()
          .flatMap((it) => it.reads ?? []),
        ...this.creates.flatMap((it) => it.reads ?? []),
        ...this.crumbs.flatMap((it) => it.reads ?? []),
        ...this.sections.flatMap((section) =>
          section.tabs.flatMap((tab) => tab.reads ?? []),
        ),
        ...this.palette.flatMap((it) => it.reads ?? []),
        ...this.headerSubtitles.flatMap((it) => it.reads ?? []),
        ...this.modes.flatMap((it) => it.reads ?? []),
      ]),
    ];
  }
}

export const PROJECT_MODE_KEY = "project";

export const SETTINGS_MODE_KEY = "settings";

export type ProjectModeDot = "running" | "waiting" | "unread";

/**
 * One mode of the project sidebar (Project, Chat, Agents, Settings — #Q5577,
 * #Q5603).
 */
export interface ProjectModeContribution {
  key: string;
  labelKey: string;
  icon: ComponentType<{ className?: string }>;
  order: number;
  /**
   * Whether this mode appears as a segment in `ProjectModeSwitch` (defaults to
   * `true`). Set to `false` for modes entered by their own control (such as
   * Settings via the project block's cog, #Q5603).
   */
  segment?: boolean;
  /**
   * Route pushed the first time the mode is entered in a project (before the
   * session remembers a deeper page for it).
   */
  landingRoute: string;
  /**
   * Predicate returning true while `routeName` belongs to this mode.
   */
  activeOn: (routeName: string) => boolean;
  /**
   * Capability, permission, and atom gate. Must be pure (read atoms via
   * `context.get`, never hooks).
   */
  enabled: (project: ShellProject, context: ProjectShellContext) => boolean;
  /**
   * Atoms read by `enabled`, `count`, or `dot`, subscribed once by the shell.
   */
  reads?: Atom<any>[];
  /**
   * Optional unread/badge count rendered inside the mode's segment.
   */
  count?: (context: ProjectShellContext) => string | number | undefined;
  /**
   * Optional activity dot rendered inside the mode's segment label.
   */
  dot?: (context: ProjectShellContext) => ProjectModeDot | undefined;
  /**
   * Sidebar body component passed to `AppShell`'s `sidebarContent` while this
   * mode is active. Omitted by the built-in `"project"` mode.
   */
  sidebar?: ComponentType;
}

/**
 * The project the shell draws, with the reader's rank on it.
 */
export type ShellProject = ProjectResource & ProjectRankSource;

/**
 * One row of the header's "+" menu.
 */
export interface ProjectCreateItem {
  key: string;
  order: number;
  /**
   * Above the separator: New quest, and New session, a bot one tap away
   * (#Q6095).
   */
  primary?: boolean;
  labelKey: string;
  icon: ComponentType<{ className?: string }>;
  /**
   * ⚠️ Capability AND rank, on every row. A capability says the project does
   * this at all; a rank says whether THIS reader may. A function of the
   * project, which carries the reader's rank, and of the atoms in `reads`.
   */
  enabled: (
    project: ShellProject,
    context: Pick<ProjectShellContext, "get">,
  ) => boolean;
  reads?: Atom<any>[];
  /**
   * Where the row navigates, with the project's slug as the one param.
   */
  route?: string;
  /**
   * What the row opens instead: a dialog or sheet the menu keeps mounted,
   * open while its row is the one picked.
   */
  dialog?: ComponentType<ProjectCreateDialogProps>;
  /**
   * The sidebar entry this create belongs to, by its route name: that row
   * shows a "+" on hover, in place of its count, which opens the same
   * dialog or route as this row of the menu.
   */
  navRoute?: string;
}

export interface ProjectCreateDialogProps {
  project: ShellProject;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * What the form starts with (`projectCreateOpenAtom.draft`).
   */
  draft?: { title?: string; description?: string };
}

/**
 * What a breadcrumb or a palette contribution reads: the shell's context,
 * plus how to address a page of this project.
 */
export type ProjectLinkContext = ProjectShellContext & {
  projectSlug: string;
  path: (route: string, params: Record<string, string>) => string;
};

/**
 * One breadcrumb leaf after the section's, for a detail page.
 */
export interface ProjectCrumbContribution {
  order: number;
  reads?: Atom<any>[];
  /**
   * A leaf with its label, or with an i18n key the trail translates (a tab's
   * name, as a persona page's "Personas").
   */
  crumb: (
    context: ProjectLinkContext,
  ) =>
    | { label: string; href?: string }
    | { labelKey: string; href?: string }
    | undefined;
}

/**
 * Rows a module adds to the palette beside the sidebar's pages.
 */
export interface ProjectPaletteContribution {
  reads?: Atom<any>[];
  entries: (context: ProjectLinkContext) => ProjectNavEntry[];
}

/**
 * A small muted subtitle rendered below the project name in the sidebar header
 * (#Q5709). Must be pure (read atoms via `context.get`, never hooks).
 */
export interface ProjectHeaderSubtitleContribution {
  order: number;
  reads?: Atom<any>[];
  subtitle: (
    project: ShellProject,
    context: ProjectShellContext,
  ) => string | undefined;
}

/**
 * A pane drawn beside the page on some routes: Work's quest log.
 */
export interface ProjectAsideContribution {
  key: string;
  routes: string[];
  /**
   * Rendered before the page, in a row with it. It owns its own width,
   * collapse state and breakpoint.
   */
  component: ComponentType;
}

/**
 * A control for a page as a whole, in the header after the breadcrumb:
 * Work's List and Board switch (#Q6660). Registered here rather than drawn
 * by the page, which renders under the header and could only reach it with a
 * portal, absent from the server's HTML.
 */
export interface ProjectHeaderControlContribution {
  key: string;
  routes: string[];
  component: ComponentType;
}
