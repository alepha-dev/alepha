import type { NavBadgeTone, NavTone } from "@alepha/ui/shell";
import type { Atom, Infer, TAtomObject } from "alepha";
import { Activity, BarChart3, Gauge } from "lucide-react";

import type { CapabilityKey } from "../../../../api/schemas/capabilityKeySchema.ts";

/**
 * What a registered badge, predicate or breadcrumb reads besides its own
 * declaration (#E75, #Q2624).
 */
export interface ProjectShellContext {
  /**
   * `$page` name of the route currently open.
   */
  routeName: string;
  params: Record<string, string | undefined>;
  /**
   * The current value of a module's atom. A read, not a subscription: the
   * entry declares the atom in `reads`, and the shell subscribes.
   */
  get: <T extends TAtomObject>(atom: Atom<T>) => Infer<T> | undefined;
}

/**
 * One sidebar destination, declared rather than written as an `if`.
 */
export interface CapabilityNavEntry {
  /**
   * `$page` name. ⚠️ A plain string: route names are not typecheck-protected
   * here, so renaming one is a grep job. `app-routes.spec.ts` resolves every
   * name a nav array carries and is what turns a rename into a red test.
   */
  route: string;
  labelKey: string;
  icon: React.ComponentType<{ className?: string }>;
  /**
   * Which of the sidebar's bands this sits in.
   */
  group:
    | "activity"
    | "work"
    | "requirements"
    | "record"
    | "build"
    | "ops"
    | "config";
  /**
   * Position within the band, ascending.
   *
   * ⚠️ Explicit, because the band's order is NOT the capability enum's.
   * Record reads Folios, Releases, Reports - one from Knowledge, one from
   * Work, one from Core - and sorting by whichever capability was declared
   * first would put Reports at the top. The numbers are spaced so an entry
   * can be inserted without renumbering its neighbours.
   */
  order: number;
  /**
   * The option inside the capability this entry hangs off. Absent means the
   * capability alone decides.
   */
  option?: string;
  /**
   * Route names that light this entry up, beyond its own.
   */
  activeOn?: (routeName: string) => boolean;
  /**
   * Optional icon-tile accent tone overriding the band's default
   * ({@link BAND_TONES}). Only Errors overrides today (`"danger"`).
   */
  tone?: NavTone;
  /**
   * A count, or a short text when a count needs a mark: Chat's `@3` says
   * that some of the three unread mention the reader.
   */
  badge?: (context: ProjectShellContext) => number | string | undefined;
  /**
   * Semantic pill treatment for {@link badge}.
   */
  badgeTone?:
    | NavBadgeTone
    | ((context: ProjectShellContext) => NavBadgeTone | undefined);
  /**
   * A last say beyond the capability and the option, for an entry that hides
   * itself on DATA. Only Errors has one.
   */
  available?: (context: ProjectShellContext) => boolean;
  /**
   * The atoms `badge` and `available` read, so the shell re-renders when one
   * of them changes.
   */
  reads?: Atom<any>[];

  /**
   * The permission that OPENS this destination.
   *
   * Filtered here rather than at the page, because a nav entry leading to a
   * 403 is worse than no entry: it advertises a place the reader cannot go.
   * The page's own loader refuses too - this is not enforcement, and a hidden
   * entry never was.
   *
   * Absent means the capability alone decides, which is right for Activity:
   * every rank holds `project:read`, so gating it would be a check that can
   * never fail.
   */
  permission?: string;
  /**
   * For a {@link CORE_NAV} entry: the switch that hides it (#Q4007). Absent
   * means always shown, which only the dashboard is now.
   */
  capability?: CapabilityKey;
}

/**
 * The sidebar's bands, top to bottom. Settings follows the last one.
 *
 * Exported so the order is a fact a spec can read rather than an array
 * literal inside `ProjectView`: `config` is last because what configures a
 * project sits directly above Settings (#Q2678).
 */
export const NAV_BANDS: CapabilityNavEntry["group"][] = [
  "activity",
  "work",
  // Requirements alone, between Errors (the end of Work) and Folios (the
  // start of Record), with the groups' own gap on each side (#Q3830). Empty
  // without Plan's Requirements option, and an empty group is dropped.
  "requirements",
  "record",
  "build",
  "ops",
  "config",
];

/**
 * Default icon-tile accent tone per sidebar band (#Q5477).
 */
export const BAND_TONES: Record<CapabilityNavEntry["group"], NavTone> = {
  activity: "primary",
  work: "indigo",
  requirements: "success",
  record: "warning",
  build: "primary",
  ops: "info",
  config: "neutral",
};

/**
 * The sidebar's groups: one per band, Settings joining the last band rather
 * than standing alone under it, so the config band and Settings read as one
 * group with no gap between them (#Q2936). With that band empty, Settings is
 * a group of its own and keeps its separation from the band above. Empty
 * groups are dropped.
 */
export const navGroupsWithSettings = <T>(
  bands: T[][],
  settings: T,
): { items: T[] }[] =>
  bands
    .map((items, index) => ({
      items: index === bands.length - 1 ? [...items, settings] : items,
    }))
    .filter((group) => group.items.length > 0);

/**
 * The entries no capability owns.
 *
 * The dashboard is the project's landing page and Activity sits under it;
 * both say something whatever else is turned off, which is what makes them
 * Core. Reports is Core because its TABS declare capabilities - Quality
 * is Build's (#E162) and Members comes from a core table, so a Build-only
 * project would lose its Quality tab along with the Reports entry.
 */
export const CORE_NAV: CapabilityNavEntry[] = [
  {
    // The project's landing page, and therefore first. ⚠️ No `permission`,
    // like Activity below it: `project:read` is the floor every rank holds,
    // so gating either would be a check that can never fail.
    route: "projectDashboard",
    labelKey: "project.menu.dashboard",
    // Lit on every dashboard of the project, not only the first (#Q3300).
    activeOn: (name) =>
      name === "projectDashboard" || name === "projectDashboardNamed",
    icon: Gauge,
    group: "activity",
    order: 10,
  },
  {
    route: "projectActivity",
    // Its own switch since #Q4007, on by default.
    capability: "activity",
    labelKey: "project.menu.activity",
    icon: Activity,
    group: "activity",
    order: 20,
  },
  /*
   * ⚠️ **No Notifications entry, and it is not an omission** (feedback
   * #P2127). The header bell is the door to the inbox: two controls for
   * one list, both badged with the same count, one of them three centimetres
   * from the other.
   *
   * What that entry's own note argued still holds for the page and the bell,
   * so it is kept here rather than deleted with the row. The inbox is
   * **Core, not a capability**: a mention comes from a quest comment
   * (`plan`) or a feedback comment (`plan.feedback`), and a release publish
   * from `plan`. It was argued when feedback was a capability of its own
   * (Support, until #E143): hung off either, one kind of message had no door.
   *
   * The list is no longer a project page at all (#Q3564): it is the
   * account dialog's Inbox section, since it shows every project's
   * messages, and `/inbox` is gone.
   */
  {
    route: "projectReports",
    // Its own switch since #Q4007, on by default.
    capability: "reports",
    permission: "stats:read",
    labelKey: "project.menu.reports",
    icon: BarChart3,
    group: "record",
    order: 30,
    // Every tab, Quality's included since it lost its own entry with Build
    // (#Q4217).
    activeOn: (name) => name === "projectReports" || name.startsWith("reports"),
  },
];
