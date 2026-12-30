import {
  formatReference,
  lazyPart,
  AccountDeletionRegistry,
  DashboardPickerRegistry,
  ElementReferenceRegistry,
  ProjectShellRegistry,
  ProjectStatusBarRegistry,
  type ReportsFilter,
  ReportsTabRegistry,
  capabilityOption,
  hasCapability,
  canInProject,
  AssistantSuggestionRegistry,
  ComposerTrayRegistry,
  SettingsEntriesRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import {
  Flag,
  Grid3x2,
  Inbox,
  Layers,
  User,
  Tag,
  Ruler,
  Signal,
  MapPin,
  PanelTop,
  MessageSquarePlus,
  ScrollText,
} from "lucide-react";

import { currentAreaAtom } from "../atoms/currentAreaAtom.ts";
import { currentEpicAtom } from "../atoms/currentEpicAtom.ts";
import { currentEpicCountAtom } from "../atoms/currentEpicCountAtom.ts";
import { currentFeedbackCountAtom } from "../atoms/currentFeedbackCountAtom.ts";
import { currentQuestAtom } from "../atoms/currentQuestAtom.ts";
import { currentQuestCountAtom } from "../atoms/currentQuestCountAtom.ts";
import { currentReleasesAtom } from "../atoms/currentReleasesAtom.ts";
import { useEpicReviewTray } from "../components/project/epics/review-tray/useEpicReviewTray.tsx";
import { useDashboardEpicOptions } from "../components/project/epics/useDashboardEpicOptions.ts";
import { useEpicReferences } from "../components/project/epics/useEpicReferences.ts";
import { useEpicRows } from "../components/project/epics/useEpicRows.ts";
import { useFeedbackReferences } from "../components/project/feedback/useFeedbackReferences.ts";
import ProjectQuestLogAside from "../components/project/ProjectQuestLogAside.tsx";
import { useAuthoredQuestsDeletionLine } from "../components/project/quest/useAuthoredQuestsDeletionLine.ts";
import { useDashboardQuestTags } from "../components/project/quest/useDashboardQuestTags.ts";
import { useQuestElementImageUpload } from "../components/project/quest/useQuestElementImageUpload.ts";
import { useQuestReferences } from "../components/project/quest/useQuestReferences.ts";
import { useQuestRows } from "../components/project/quest/useQuestRows.ts";
import QuestsViewSwitch from "../components/project/QuestsViewSwitch.tsx";
import { latestReleasedVersion } from "../components/project/releases/latestReleasedVersion.ts";
import StatusBarRelease from "../components/project/releases/StatusBarRelease.tsx";
import { useDashboardReleaseOptions } from "../components/project/releases/useDashboardReleaseOptions.ts";
import { useReleaseReferences } from "../components/project/releases/useReleaseReferences.ts";
import {
  useReportAreaOptions,
  useReportEpicOptions,
  useReportMemberOptions,
  useReportPageOptions,
  useReportPriorityOptions,
  useReportReleaseOptions,
  useReportSizeOptions,
  useReportTagOptions,
} from "../components/project/reports/useReportFilterOptions.ts";

/**
 * Work's part of the project shell, registered on core's
 * `ProjectShellRegistry` (#E75, #Q2624): the Quests, Kanban, Epics, Releases
 * and Feedback entries with their badges, the Quests settings section, the
 * quest, epic, release and feedback creates, the epic, quest and release
 * breadcrumb leaves, the quest log beside the Quests pages, the quest, epic,
 * feedback and release `[[...]]` references, the agent prompt kinds, and the
 * dashboard's tag, epic and release pickers, and the Overview, Quests and
 * Members tabs of Reports.
 */
export class WorkShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly statusBar = $inject(ProjectStatusBarRegistry);
  protected readonly references = $inject(ElementReferenceRegistry);
  protected readonly pickers = $inject(DashboardPickerRegistry);
  protected readonly deletion = $inject(AccountDeletionRegistry);
  protected readonly reports = $inject(ReportsTabRegistry);
  protected readonly suggestions = $inject(AssistantSuggestionRegistry);
  protected readonly entries = $inject(SettingsEntriesRegistry);
  protected readonly trays = $inject(ComposerTrayRegistry);

  constructor() {
    // An epic's open review questions, docked above the composer of a
    // conversation about it (#Q5880).
    this.trays.register({
      key: "epic-review",
      order: 10,
      useTray: useEpicReviewTray,
    });
    // Plan's half of Settings > Quests > Feedback (#Q5174): the trusted
    // reporters, while the inbox is on and the reader may triage it.
    this.entries.register({
      key: "feedback",
      order: 10,
      visible: (project) =>
        capabilityOption(project, "plan", "feedback") &&
        canInProject(project, "feedback:triage"),
      component: lazyPart(
        () =>
          import("../components/project/settings/ProjectSettingsFeedbackPage.tsx"),
      ),
    });

    // The assistant's prompts on Work's pages (#Q3585).
    this.suggestions.register({
      routes: (name) => name === "projectQuest",
      keys: [
        "assistant.suggest.quest.left",
        "assistant.suggest.quest.discussion",
        "assistant.suggest.quest.dependencies",
      ],
    });
    this.suggestions.register({
      routes: (name) => name === "projectEpic",
      keys: [
        "assistant.suggest.epic.lack",
        "assistant.suggest.epic.blocked",
        "assistant.suggest.epic.next",
      ],
    });
    this.suggestions.register({
      routes: (name) => name === "projectFeedback",
      keys: [
        "assistant.suggest.feedback.pending",
        "assistant.suggest.feedback.group",
        "assistant.suggest.feedback.file",
      ],
    });
    this.shell.registerNav("plan", [
      {
        route: "projectQuests",
        permission: "quest:read",
        labelKey: "project.menu.quests",
        icon: Grid3x2,
        group: "work",
        order: 10,
        // Highlighted from anywhere under Quests, not just the list: opening
        // a quest used to clear the sidebar entirely, so the one page you
        // were deepest inside was the one that said where you were not.
        activeOn: (name) =>
          name === "projectQuests" ||
          name === "project" ||
          name === "projectQuest" ||
          name === "projectQuestGraph",
        reads: [currentQuestCountAtom],
        badge: (ctx) => ctx.get(currentQuestCountAtom)?.count || undefined,
        badgeTone: "neutral",
      },
      {
        // A lens on quests, so it sits right after them: scope, then the
        // items.
        route: "projectEpics",
        permission: "epic:read",
        labelKey: "project.menu.epics",
        icon: Layers,
        group: "work",
        order: 30,
        option: "epics",
        activeOn: (name) => name === "projectEpics" || name === "projectEpic",
        // Draft epics only. A draft epic is a gate holding its quests out of
        // the Quests count beside it, so this is the sidebar's only trace of
        // that work.
        reads: [currentEpicCountAtom],
        badge: (ctx) => ctx.get(currentEpicCountAtom)?.count || undefined,
        badgeTone: "warning",
      },
      {
        // Between Folios and Reports.
        route: "projectReleases",
        permission: "release:read",
        labelKey: "project.menu.releases",
        icon: Flag,
        group: "record",
        order: 20,
        option: "releases",
        activeOn: (name) =>
          name === "projectReleases" || name === "projectRelease",
      },
      {
        // Arrived rather than chosen. Feedback leads because a human wrote
        // it; an error is filed by a machine.
        route: "projectFeedback",
        permission: "feedback:read",
        labelKey: "project.menu.feedback",
        icon: Inbox,
        group: "work",
        order: 40,
        option: "feedback",
        reads: [currentFeedbackCountAtom],
        badge: (ctx) => ctx.get(currentFeedbackCountAtom)?.count || undefined,
        badgeTone: "warning",
      },
    ]);

    // Settings > Quests (#Q5612): Plan's own sidebar section right after
    // Notifications, one tab per subject (#Q6488). Feedback is listed only
    // while a module has a section to show in it, and Requirements only while
    // the Requirements option is on (#Q4259).
    this.shell.registerSettings({
      key: "quests",
      capability: "plan",
      order: 40,
      labelKey: "project.settings.nav.quests",
      icon: Grid3x2,
      tabs: [
        {
          route: "projectSettingsWork",
          labelKey: "project.settings.tab.quests",
        },
        {
          route: "projectSettingsBoard",
          labelKey: "project.settings.tab.kanban",
        },
        {
          route: "projectSettingsAreas",
          labelKey: "project.settings.tab.areas",
          requires: "area:read",
          alsoOn: ["projectSettingsArea"],
        },
        {
          route: "projectSettingsTagColors",
          labelKey: "project.settings.tab.tags",
        },
        {
          route: "projectSettingsFeedback",
          labelKey: "project.settings.tab.feedback",
          visible: (project) => this.entries.sections(project).length > 0,
          // Both only redirect here.
          alsoOn: ["projectSettingsEntries", "projectSettingsErrors"],
        },
        {
          route: "projectSettingsRequirements",
          labelKey: "project.settings.tab.requirements",
          visible: (project) =>
            capabilityOption(project, "plan", "requirements"),
        },
      ],
    });

    // ⚠️ New quest was once the one item gated on the PERMISSION alone. It
    // left a Remember-only project offering the one create that answers
    // 400 - the first thing a reader would try.
    this.shell.registerCreate({
      key: "quest",
      navRoute: "projectQuests",
      order: 10,
      primary: true,
      labelKey: "project.menu.create-quest",
      icon: ScrollText,
      enabled: (project) =>
        hasCapability(project, "plan") && canInProject(project, "quest:create"),
      dialog: lazyPart(
        () => import("../components/project/quest/QuestCreateMenuSheet.tsx"),
      ),
    });
    this.shell.registerCreate({
      key: "epic",
      navRoute: "projectEpics",
      order: 20,
      labelKey: "project.menu.create-epic",
      icon: Layers,
      enabled: (project) =>
        capabilityOption(project, "plan", "epics") &&
        canInProject(project, "epic:write"),
      dialog: lazyPart(
        () => import("../components/project/epics/EpicCreateMenuSheet.tsx"),
      ),
    });
    // Directly after New Epic, matching the sidebar's Epics then Releases: a
    // release is when the epic ships. `releases` is the key
    // `features.milestones` should always have had.
    this.shell.registerCreate({
      key: "release",
      navRoute: "projectReleases",
      order: 30,
      labelKey: "project.menu.create-release",
      icon: Flag,
      enabled: (project) =>
        capabilityOption(project, "plan", "releases") &&
        canInProject(project, "release:manage"),
      dialog: lazyPart(
        () =>
          import("../components/project/releases/ReleaseCreateMenuDialog.tsx"),
      ),
    });
    // Not rank-gated: this row navigates to the first-party request form,
    // which any signed-in user may submit through - membership is not its
    // gate, so a rank is not either.
    this.shell.registerCreate({
      key: "feedback",
      navRoute: "projectFeedback",
      order: 60,
      labelKey: "project.menu.create-feedback",
      icon: MessageSquarePlus,
      enabled: (project) => capabilityOption(project, "plan", "feedback"),
      route: "projectFeedbackRequest",
    });

    // The epic detail page contributes the epic's own `#number` as a leaf,
    // so the header reads "Project > Epics > #2". No `href`: the leaf is the
    // page already open.
    //
    // The number, not the title, for the reason the quest leaf gives and one
    // more: the title heads `ProjectEpicAside`, immediately under this bar,
    // so a crumb repeating it would put the same words twice on screen a few
    // pixels apart.
    this.shell.registerCrumb({
      order: 20,
      reads: [currentEpicAtom],
      crumb: (ctx) => {
        const epic = ctx.get(currentEpicAtom);
        return ctx.routeName === "projectEpic" && epic
          ? { label: formatReference("epic", epic.number) }
          : undefined;
      },
    });
    // Same shape for the quest detail page: `#1208` as an inert leaf. The
    // number, not the title: the title is already the first thing on the
    // page, and a long one would push the crumbs off the bar.
    this.shell.registerCrumb({
      order: 30,
      reads: [currentQuestAtom],
      crumb: (ctx) => {
        const quest = ctx.get(currentQuestAtom);
        return ctx.routeName === "projectQuest" && quest
          ? { label: formatReference("quest", quest.shortId) }
          : undefined;
      },
    });
    // The release detail page contributes its TAG, the one leaf on this bar
    // that is not a `#number`: the number is the internal sequence and nobody
    // reading the bar knows it. Read straight from the route params, as the
    // route has no loader and no atom of its own.
    this.shell.registerCrumb({
      order: 40,
      reads: [currentReleasesAtom],
      crumb: (ctx) => {
        const tag = ctx.params.releaseTag;
        if (ctx.routeName !== "projectRelease" || !tag) return undefined;
        // The title too where it says something the tag does not: it defaults
        // to the tag, and the page draws no title of its own.
        const title = ctx
          .get(currentReleasesAtom)
          ?.find((it) => it.tag === tag)?.title;
        return {
          label: title && title !== tag ? `${tag} · ${title}` : String(tag),
        };
      },
    });

    // An area's settings page ends its trail with the area's name (#Q3408),
    // where it used to carry a "Back to areas" link: the Areas tab on the
    // settings plate is the way back up.
    this.shell.registerCrumb({
      order: 45,
      reads: [currentAreaAtom],
      crumb: (ctx) => {
        const area = ctx.get(currentAreaAtom);
        return ctx.routeName === "projectSettingsArea" && area
          ? { label: area.name }
          : undefined;
      },
    });

    // The quest log: the viewer's open quests, grouped by area, beside
    // `/quests` (list or board) and a quest page, so moving between quests needs no
    // trip back to the list. Restored for testing after #Q3566 removed it;
    // it collapses to a rail (`questLogCollapsedAtom`).
    this.shell.registerAside({
      key: "quest-log",
      routes: ["projectQuests", "projectQuest"],
      // Eager, unlike the other parts: the frame is small, and a lazy one
      // rendered nothing until its chunk arrived, so every reload drew the
      // page full width and then pushed it right when the pane landed. The
      // frame reserves the pane's width at once; only the list inside it is
      // lazy (`ProjectQuestLogAside`).
      component: ProjectQuestLogAside,
    });

    this.shell.registerHeaderControl({
      key: "quests-view",
      routes: ["projectQuests"],
      component: QuestsViewSwitch,
    });

    // Picker order: after folios, and epics after quests because a project
    // has far fewer of them, so they are rarely what a prefix-free search
    // is reaching for. Feedback and releases are resolved, not offered.
    this.references.register({
      kind: "quest",
      order: 20,
      brokenKey: "folios.wikilink.broken.questNotFound",
      href: (projectSlug, ref) => `/${projectSlug}/quests/${ref.number}`,
      match: (path, projectSlug) =>
        WorkShell.matchPage(
          path,
          projectSlug,
          /^\/([^/]+)\/quests\/(\d+)(?:[#?]|$)/,
        ),
      preview: lazyPart(
        () => import("../components/project/quest/QuestReferencePreview.tsx"),
      ),
      panel: lazyPart(
        () => import("../components/project/quest/QuestReferencePanel.tsx"),
      ),
      useReferences: useQuestReferences,
      useRows: useQuestRows,
      useImageUpload: useQuestElementImageUpload,
    });
    this.references.register({
      kind: "epic",
      order: 30,
      brokenKey: "folios.wikilink.broken.epicNotFound",
      href: (projectSlug, ref) => `/${projectSlug}/epics/${ref.number}`,
      match: (path, projectSlug) =>
        WorkShell.matchPage(
          path,
          projectSlug,
          /^\/([^/]+)\/epics\/(\d+)(?:[#?]|$)/,
        ),
      preview: lazyPart(
        () => import("../components/project/epics/EpicReferencePreview.tsx"),
      ),
      panel: lazyPart(
        () => import("../components/project/epics/EpicReferencePanel.tsx"),
      ),
      useReferences: useEpicReferences,
      useRows: useEpicRows,
    });
    // Feedback has no page of its own, so `#P120` links to the inbox naming
    // the item.
    this.references.register({
      kind: "feedback",
      order: 40,
      brokenKey: "folios.wikilink.broken.feedbackNotFound",
      href: (projectSlug, ref) =>
        `/${projectSlug}/feedback?feedback=${ref.number}`,
      match: (path, projectSlug) =>
        WorkShell.matchPage(
          path,
          projectSlug,
          /^\/([^/]+)\/feedback\?feedback=(\d+)(?:[#&]|$)/,
        ),
      preview: lazyPart(
        () =>
          import("../components/project/feedback/FeedbackReferencePreview.tsx"),
      ),
      useReferences: useFeedbackReferences,
    });
    // `#R12` resolves the number and navigates by the release's TAG, which
    // is what the page takes; a release with no tag links to the list.
    this.references.register({
      kind: "release",
      order: 50,
      brokenKey: "folios.wikilink.broken.releaseNotFound",
      href: (projectSlug, ref) =>
        ref.tag
          ? `/${projectSlug}/releases/${encodeURIComponent(ref.tag)}`
          : `/${projectSlug}/releases`,
      match: (path, projectSlug) => {
        const tag = WorkShell.matchPage(
          path,
          projectSlug,
          /^\/([^/]+)\/releases\/([^/?#]+)(?:[#?]|$)/,
        );
        return tag === undefined ? undefined : decodeURIComponent(tag);
      },
      preview: lazyPart(
        () =>
          import("../components/project/releases/ReleaseReferencePreview.tsx"),
      ),
      useReferences: useReleaseReferences,
    });

    this.pickers.registerTags({ useTags: useDashboardQuestTags });
    this.pickers.registerSubject({
      kind: "epic",
      order: 10,
      emptyKey: "dashboard.scope.noEpics",
      useOptions: useDashboardEpicOptions,
      toScope: (id) => ({ kind: "epic", epicId: id }),
      selectedId: (scope) => (scope.kind === "epic" ? scope.epicId : undefined),
    });
    this.pickers.registerSubject({
      kind: "release",
      order: 20,
      emptyKey: "dashboard.scope.noReleases",
      useOptions: useDashboardReleaseOptions,
      toScope: (id) => ({ kind: "release", releaseId: id }),
      selectedId: (scope) =>
        scope.kind === "release" ? scope.releaseId : undefined,
    });

    // What deleting an account takes with it from this module.
    this.deletion.register({
      key: "authored-quests",
      order: 10,
      useLine: useAuthoredQuestsDeletionLine,
    });

    this.reports.register({
      route: "reportsFlow",
      labelKey: "project.reports.nav.flow",
      order: 8,
      needs: "plan",
      filters: [
        "period",
        "compare",
        "area",
        "releaseId",
        "priority",
        "size",
        "tag",
        "epicId",
        "memberId",
      ],
    });
    this.reports.register({
      route: "reportsReleases",
      labelKey: "project.reports.nav.releases",
      order: 9,
      needs: "plan",
      option: "releases",
      filters: ["period", "compare", "releaseId"],
    });
    this.reports.register({
      route: "reportsFeedback",
      labelKey: "project.reports.nav.feedback",
      order: 9.7,
      needs: "plan",
      option: "feedback",
      requires: "feedback:read",
      filters: ["period", "compare", "page", "area"],
    });
    this.registerReportFilters();

    // Active release segment in the desktop project status bar (#Q5518).
    this.statusBar.register({
      key: "release",
      side: "right",
      order: 10,
      component: StatusBarRelease,
    });

    // Latest published release version shown below the project name in the
    // sidebar header (#Q5709), reading `currentReleasesAtom` with zero extra
    // network requests.
    this.shell.registerHeaderSubtitle({
      order: 10,
      reads: [currentReleasesAtom],
      subtitle: (project, ctx) => {
        if (
          !hasCapability(project, "plan") ||
          !capabilityOption(project, "plan", "releases") ||
          !canInProject(project, "release:read")
        ) {
          return undefined;
        }
        return latestReleasedVersion(ctx.get(currentReleasesAtom));
      },
    });
  }

  /**
   * The bar's Work filters: their options are this module's atoms, and core
   * names none of them.
   */
  protected registerReportFilters(): void {
    const filter = (filter: Omit<ReportsFilter, "needs">) =>
      this.reports.registerFilter({ ...filter, needs: "plan" });
    filter({
      key: "area",
      labelKey: "reports.filter.area",
      emptyKey: "reports.filter.area.all",
      icon: MapPin,
      useOptions: useReportAreaOptions,
    });
    filter({
      key: "releaseId",
      labelKey: "reports.filter.release",
      emptyKey: "reports.filter.release.all",
      icon: Flag,
      useOptions: useReportReleaseOptions,
    });
    filter({
      key: "priority",
      labelKey: "reports.filter.priority",
      emptyKey: "reports.filter.priority.all",
      icon: Signal,
      useOptions: useReportPriorityOptions,
    });
    filter({
      key: "size",
      labelKey: "reports.filter.size",
      emptyKey: "reports.filter.size.all",
      icon: Ruler,
      useOptions: useReportSizeOptions,
    });
    filter({
      key: "tag",
      labelKey: "reports.filter.tag",
      emptyKey: "reports.filter.tag.all",
      icon: Tag,
      useOptions: useReportTagOptions,
    });
    filter({
      key: "epicId",
      labelKey: "reports.filter.epic",
      emptyKey: "reports.filter.epic.all",
      icon: Layers,
      useOptions: useReportEpicOptions,
    });
    filter({
      key: "page",
      labelKey: "reports.filter.page",
      emptyKey: "reports.filter.page.all",
      icon: PanelTop,
      useOptions: useReportPageOptions,
    });
    filter({
      key: "memberId",
      labelKey: "reports.filter.member",
      emptyKey: "reports.filter.member.all",
      icon: User,
      useOptions: useReportMemberOptions,
    });
  }

  /**
   * The second capture of `pattern` when its first is this project's slug.
   * The project segment is matched as an opaque segment and compared, since
   * a slug cannot be told from any other first segment by shape alone.
   */
  protected static matchPage(
    path: string,
    projectSlug: string,
    pattern: RegExp,
  ): string | undefined {
    const match = pattern.exec(path);
    return match && match[1] === projectSlug ? match[2] : undefined;
  }
}
