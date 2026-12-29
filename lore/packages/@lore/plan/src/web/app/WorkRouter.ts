import { type ReportsUrl, reportsUrlSchema } from "@lore/core/schemas";
import {
  $pageProject,
  $pageProjectSettings,
  currentProjectAtom,
  CoreRouter,
  capabilityOption,
  hasCapability,
  canInProject,
  ProjectPageSkeleton,
  RedirectPage,
  ReportsTabRegistry,
  ReportsUrlQuery,
  SettingsEntriesRegistry,
} from "@lore/core/web";
import { $inject, Alepha, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { QueryCache, withRetry } from "alepha/react";
import { $page, NotFound, Redirection } from "alepha/react/router";
import { isHttpError, NotFoundError } from "alepha/server";
import { $client } from "alepha/server/links";
import { createElement } from "react";

import type { AreaController } from "../../api/controllers/AreaController.ts";
import type { EpicController } from "../../api/controllers/EpicController.ts";
import type { FeedbackController } from "../../api/controllers/FeedbackController.ts";
import type { ProjectReportsController } from "../../api/controllers/ProjectReportsController.ts";
import type { QuestCommentController } from "../../api/controllers/QuestCommentController.ts";
import type { QuestController } from "../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../api/schemas/questResourceSchema.ts";
import { currentAreaAtom } from "./atoms/currentAreaAtom.ts";
import { currentEpicAtom } from "./atoms/currentEpicAtom.ts";
import { currentQuestAtom } from "./atoms/currentQuestAtom.ts";
import { FEEDBACK_PAGE_SIZE } from "./components/project/feedback/feedbackPageSize.ts";

/**
 * Work's pages (#E75): quests, the board, epics, releases, feedback, the Work settings tabs and Reports' Overview, Quests and Members tabs.
 * Each page mounts under core with `$pageProject` or `parent:`, so no
 * router names another module's page.
 */
export class WorkRouter {
  core = $inject(CoreRouter);
  alepha = $inject(Alepha);
  questApi = $client<QuestController>();
  questCommentApi = $client<QuestCommentController>();
  projectReportsApi = $client<ProjectReportsController>();
  reportsUrl = $inject(ReportsUrlQuery);
  reportsTabs = $inject(ReportsTabRegistry);
  settingsEntries = $inject(SettingsEntriesRegistry);
  feedbackApi = $client<FeedbackController>();
  epicApi = $client<EpicController>();
  areaApi = $client<AreaController>();
  dateTime = $inject(DateTimeProvider);

  /**
   * A loader's read, tried again on a timeout: a 408, 502, 503 or 504 (a
   * database timeout answers 503), a `TimeoutError` or a network failure, up
   * to twice, 1 s then 2 s apart. A loader that throws replaces the whole
   * page with the error page, so one slow read must not be the end of it
   * (#Q5147). A 404 or a 500 fails at once, as before.
   */
  protected read<T>(fn: () => Promise<T>): Promise<T> {
    return withRetry(fn, { retry: 2, dateTime: this.dateTime });
  }
  /**
   * The quest list.
   *
   * ⚠️ **Moved off `/` when Activity took the project root.** It sits at
   * `/quests`, which also makes it consistent with `projectQuest` at
   * `/quests/:shortId` - a SIBLING, not a child, so no quest deep link
   * moved with it. Every caller reaches this page by NAME
   * (`router.path("projectQuests", …)`), so the path change touched no
   * call site; a bare `/:projectSlug` bookmark now lands on Activity.
   */
  /**
   * The Quests page's layout: the List | Board plate tabs (`QuestsPlate`)
   * over a `NestedView`, so switching tabs swaps only the body. The tabs
   * used to be drawn by each view, and every switch unmounted the plate with
   * its page: a blank flash on every click.
   *
   * It also carries the capability and rank gate both tabs share. Its path
   * is `/quests`, beside `projectQuest` at `/quests/:shortId`, the shape the
   * Apps layout already has at `/apps/:app/:env` beside `/apps/:app`.
   */
  projectQuestsLayout = $pageProject({
    name: "projectQuestsLayout",
    path: "/quests",
    children: () => [this.projectQuests],
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Quests`,
    }),
    // ⚠️ The loader GATES and fetches nothing. It used to redirect to
    // `/kanban` when the project's `defaultSurface` said so; the setting is
    // gone (feedback #2066), and the prohibition is unchanged: a bare
    // `/:projectSlug` lands on `projectDashboard` and nothing may send a
    // project URL anywhere, because a redirect there is the shape #156 was
    // about. What it does now is the capability check every capability's
    // landing route carries - see `projectFolios` for the rule.
    loader: async () => this.gateQuests(),
    lazy: () => import("./components/project/QuestsPlate.tsx"),
  });

  projectQuests = $page({
    name: "projectQuests",
    // Empty, not "/": the layout's own `/quests` is the List tab's URL,
    // with no trailing slash.
    path: "",
    schema: {
      /**
       * The quests table's filters, seeded from the URL on arrival — the
       * drill-through target for a dashboard card, and for any link that
       * wants to open one slice of the backlog. `?status=todo&tag=needs-answer`
       * opens the list already narrowed, and the toolbar's Share item is what
       * produces such a link.
       *
       * Multi-value filters are comma-joined (`?status=todo,in_progress`), the
       * same spelling `getQuests` takes on the wire, because
       * `parseQueryString` returns one value per key and a repeated param
       * keeps only the last.
       *
       * ⚠️ **One-directional, and it has to stay that way.** The URL seeds
       * the filter on entry; the filter NEVER writes back. `?view=kanban`
       * was removed for exactly this (#156): an effect that restored a
       * missing param keyed on `useRouterState`, which is a global store, so
       * the outgoing render on the way *out* of the page saw the next
       * route's empty query and bounced the user straight back. Every
       * sidebar link was dead. A page cannot tell "nobody has chosen yet"
       * from "we are leaving" while the state lives in the URL — so nothing
       * here may reintroduce a write-back.
       *
       * ⚠️ Typed as free text, not the status enum, and not as arrays. A
       * schema that rejects an unknown value turns a stale bookmark into an
       * error page; DataTable decodes each param against the table's own
       * filter schema and drops what it refuses, so a bad value degrades to
       * the unfiltered list.
       */
      query: z.object({
        status: z.text().optional(),
        search: z.text().optional(),
        area: z.text().optional(),
        tag: z.text().optional(),
        release: z.text().optional(),
        // The presets' filters (`questPresets.ts`).
        assignee: z.text().optional(),
        priority: z.text().optional(),
        stale: z.text().optional(),
        completed: z.text().optional(),
      }),
    },
    // The List or the Board, by `questsViewAtom`: one URL for both views.
    lazy: () => import("./components/project/ProjectQuestsView.tsx"),
  });

  /**
   * The capability and rank check of the Quests layout, so of both its tabs
   * (List and Board, both `/quests`): the landing route of Work, so it refuses
   * with Work off, as every capability's landing route does.
   */
  protected gateQuests(): void {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    if (!hasCapability(project, "plan")) {
      throw new NotFoundError("Work is not enabled for this project");
    }
    // ⚠️ A permission NAME, and a module-level function rather than
    // `useRank()`: a `$page` loader runs outside React and cannot call a
    // hook, and the loader and the component must not disagree about which
    // pages exist. Same arrangement as `hasCapability` beside it.
    //
    // 404 rather than 403, matching the capability guard above it: a page
    // the reader may not open is a page that does not exist for them, and a
    // 403 would confirm what is behind it.
    if (!canInProject(project, "quest:read")) {
      throw new NotFoundError("Your rank does not open quests here");
    }
  }

  projectQuest = $pageProject({
    loading: ProjectPageSkeleton,
    path: "/quests/:shortId",
    schema: {
      params: z.object({
        shortId: z.integer(),
      }),
    },
    head: (props, previous) => {
      const questTitle = (props as { quest?: { title?: string } } | undefined)
        ?.quest?.title;
      return {
        title: `${previous?.title ?? ""} › ${questTitle ?? "Quest"}`,
      };
    },
    lazy: () => import("./components/project/quest/QuestView.tsx"),
    loader: async ({ params }) => {
      const project = this.alepha.store.get(currentProjectAtom);
      if (!project) {
        throw new NotFoundError("Project not found");
      }
      const cache = this.alepha.inject(QueryCache);
      const key = ["quest", project.id, params.shortId];
      // Serve a revisited quest from the query cache immediately (#Q4966);
      // `QuestView`'s `liveRefresh` query handles fresh hits (0 requests) and
      // background stale-while-revalidate when past its `staleTime`.
      const cached = this.alepha.isBrowser()
        ? (cache.get(key)?.data as QuestResource | undefined)
        : undefined;
      if (cached) {
        await this.seedQuestContext(cached);
        this.alepha.store.set(currentQuestAtom, cached);
        return { quest: cached };
      }
      const quest = await this.questApi.getQuestByShortId({
        params: {
          projectId: project.id,
          shortId: params.shortId,
        },
      });
      // Seeds the page's own refresh query (#Q3860), so it starts fresh on
      // the quest just read instead of asking for it a second time.
      cache.set(key, quest);
      await this.seedQuestContext(quest);
      this.alepha.store.set(currentQuestAtom, quest);
      return { quest };
    },
    onLeave: () => {
      this.alepha.store.set(currentQuestAtom, undefined);
    },
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return createElement(NotFound, { style: { height: "100%" } });
      }
    },
  });

  /**
   * Reads what the quest page draws around its quest, the questline above
   * the description and the comments between its history and its composer,
   * into the entries `QuestView` and `QuestDiscussion` read. Read after the
   * first paint, both came in above what was already on screen and pushed it
   * down (#Q6139). A failed read is left to the page, which makes it again.
   */
  protected async seedQuestContext(quest: QuestResource): Promise<void> {
    const cache = this.alepha.inject(QueryCache);
    const seed = async (key: unknown[], read: () => Promise<unknown>) => {
      if (cache.get(key)) return;
      try {
        cache.set(key, await read());
      } catch {
        // The page's own query asks again, and reports.
      }
    };
    const params = { id: quest.id };
    await Promise.all([
      seed(["quest-line", quest.id], () =>
        this.questApi.getQuestLine({ params }),
      ),
      seed(["quest-comments", quest.id, quest.updatedAt], async () => ({
        questId: quest.id,
        rows: await this.questCommentApi.listQuestComments({
          params,
          query: {},
        }),
      })),
    ]);
  }

  // Quest dependency graph page (Lore #98). Focused quest's connected
  // `dependsOn` component, laid out client-side, loaded once on mount.
  /**
   * One quest's questline: the `dependsOn` component it sits in, drawn with
   * the same `Questline` map the epic's Flow tab uses.
   *
   * ⚠️ **A quest inside an epic never renders here.** Its questline is the
   * epic's, and the epic's Flow tab already draws it beside that epic's own
   * chrome, so the loader redirects there rather than showing a second,
   * lonelier copy of the same map. The route survives for the quests that
   * belong to no epic, which are the ones with nowhere else to be drawn.
   *
   * The redirect is decided by `getQuestline`, in the same call that fetches
   * the component - the fork cannot be decided client-side, and answering it
   * in a second round trip would mean a page that renders and then navigates
   * away.
   *
   * The path keeps `/graph`. It is a link people already hold, and the page
   * behind it still answers the question that name asks.
   */
  projectQuestGraph = $pageProject({
    name: "projectQuestGraph",
    path: "/quests/:shortId/graph",
    schema: {
      params: z.object({
        shortId: z.integer(),
      }),
    },
    head: (props, previous) => {
      const quest = (props as { quest?: { title?: string } } | undefined)
        ?.quest;
      return {
        title: `${previous?.title ?? ""} › ${quest?.title ?? "Quest"} › Questline`,
      };
    },
    lazy: () => import("./components/project/quest/QuestQuestline.tsx"),
    loader: async ({ params }) => {
      const project = this.alepha.store.get(currentProjectAtom);
      if (!project) {
        throw new NotFoundError("Project not found");
      }
      const { epic, quests } = await this.questApi.getQuestline({
        params: {
          projectId: project.id,
          shortId: params.shortId,
        },
      });

      if (epic) {
        // `?tab=flow` is what `useDetailTab` reads on the epic page, so this
        // lands on the Flow tab rather than the epic's default one.
        throw new Redirection({
          redirect: `/${project.slug}/epics/${epic.number}?tab=flow`,
        });
      }

      // The focus quest is in the component by construction - it is the
      // quest the walk started from - so the head needs no second fetch.
      const quest = quests.find((q) => q.shortId === params.shortId);
      return { quest, quests };
    },
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return createElement(NotFound, { style: { height: "100%" } });
      }
    },
  });

  projectEpics = $pageProject({
    name: "projectEpics",
    path: "/epics",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Epics`,
    }),
    // No loader: `ProjectEpics` is a DataTable, which owns its own
    // fetch (filters, sort and page are its state, not the route's). A
    // loader here would fetch the list a second time and then have it
    // discarded on mount. Same arrangement as `projectErrors`.
    lazy: () => import("./components/project/epics/ProjectEpics.tsx"),
  });

  projectEpic = $pageProject({
    loading: ProjectPageSkeleton,
    name: "projectEpic",
    // `epicNumber`, NOT `number`: route params must be unique across the
    // whole route table, or two routes with different param names at the
    // same path position silently lose the inner value.
    path: "/epics/:epicNumber",
    schema: {
      params: z.object({
        epicNumber: z.integer(),
      }),
    },
    head: (props, previous) => {
      const epic = (props as { epic?: { title?: string } } | undefined)?.epic;
      return {
        title: `${previous?.title ?? ""} › ${epic?.title ?? "Epic"}`,
      };
    },
    lazy: () => import("./components/project/epics/ProjectEpic.tsx"),
    loader: async ({ params }) => {
      const project = this.alepha.store.get(currentProjectAtom);
      if (!project) {
        throw new NotFoundError("Project not found");
      }
      const epic = await this.read(() =>
        this.epicApi.getEpicByNumber({
          params: { projectId: project.id, number: params.epicNumber },
        }),
      );
      // The breadcrumb leaf lives in `ProjectView`, the layout above this
      // route, which can only see `epicNumber`. See `currentEpicAtom`.
      this.alepha.store.set(currentEpicAtom, epic);
      // Seeds the page's own refresh query (#Q3860), as for a quest.
      this.alepha
        .inject(QueryCache)
        .set(["epic", project.id, params.epicNumber], epic);
      return { epic };
    },
    onLeave: () => {
      this.alepha.store.set(currentEpicAtom, undefined);
    },
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return createElement(NotFound, { style: { height: "100%" } });
      }
    },
  });

  projectReleases = $pageProject({
    path: "/releases",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Releases`,
    }),
    lazy: () => import("./components/project/releases/ProjectReleases.tsx"),
  });

  projectRelease = $pageProject({
    name: "projectRelease",
    // `releaseTag`, NOT `tag` and NOT `number`: route params must be unique
    // across the whole route table, or two routes with different param names
    // at the same path position silently lose the inner value. Same trap
    // `projectEpic`'s `epicNumber` documents.
    //
    // Addressed by the TAG rather than the number because
    // `/alepha/releases/0.28.0` is what the URL is for, and the tag is
    // already unique per project. `releaseTagSchema` makes it URL-safe by
    // construction; `number` stays the stable internal reference and the
    // sort key, it is simply not what addresses the page.
    path: "/releases/:releaseTag",
    schema: {
      params: z.object({
        releaseTag: z.string(),
      }),
    },
    head: (_props, previous) => ({
      // The tag is not in `props`: with no loader there is nothing to hand
      // the component, and `head` is fed the loader's result too. The page
      // reads the param from the router state instead.
      title: `${previous?.title ?? ""} › Release`,
    }),
    // No loader: the project route already holds every release with its
    // rollup in `currentReleasesAtom`, so the page resolves the tag from
    // there. A loader would fetch what is already in the store.
    lazy: () => import("./components/project/releases/ProjectRelease.tsx"),
  });

  projectFeedback = $pageProject({
    name: "projectFeedback",
    path: "/feedback",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Feedback`,
    }),
    lazy: () => import("./components/project/feedback/ProjectFeedback.tsx"),
    loader: async () => {
      const project = this.alepha.store.get(currentProjectAtom);
      if (!project) {
        throw new NotFoundError("Project not found");
      }
      if (!capabilityOption(project, "plan", "feedback")) {
        throw new NotFoundError("Support is not enabled for this project");
      }
      // ⚠️ A permission NAME, and a module-level function rather than
      // `useRank()`: a `$page` loader runs outside React and cannot call a
      // hook, and the loader and the component must not disagree about which
      // pages exist. Same arrangement as `hasCapability` beside it.
      //
      // 404 rather than 403, matching the capability guard above it: a page
      // the reader may not open is a page that does not exist for them, and a
      // 403 would confirm what is behind it.
      if (!canInProject(project, "feedback:read")) {
        throw new NotFoundError(
          "Your rank does not open the feedback inbox here",
        );
      }
      // The first page only. `Show more` fetches the rest from inside the
      // page, so the loader is one screenful regardless of inbox size.
      const { items, hasMore } = await this.feedbackApi.listFeedback({
        params: { projectId: project.id },
        query: { status: "pending", limit: FEEDBACK_PAGE_SIZE },
      });
      return { items, hasMore };
    },
  });

  /**
   * Quests > Areas: the project's areas, their stats, bulk merge and delete.
   * A tab again since #Q6488, at the address it always had.
   */
  projectSettingsAreas = $pageProjectSettings({
    name: "projectSettingsAreas",
    path: "/areas",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Areas`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsAreasPage.tsx"),
  });

  /**
   * The param is `areaId`, NOT the area's name: area names contain
   * slashes (`@alepha/ui`, `alepha/api/users`) and a path segment cannot
   * hold one. Route params must also be unique across the whole route
   * table — two routes with different param names at the same position
   * silently lose the inner value.
   */
  projectSettingsArea = $pageProjectSettings({
    name: "projectSettingsArea",
    path: "/areas/:areaId",
    schema: {
      params: z.object({ areaId: z.integer() }),
    },
    head: (props, previous) => {
      const area = (props as { area?: { name?: string } } | undefined)?.area;
      return {
        title: `${previous?.title ?? ""} › ${area?.name ?? "Area"}`,
      };
    },
    lazy: () =>
      import("./components/project/settings/ProjectSettingsAreaPage.tsx"),
    loader: async ({ params }) => {
      const area = await this.areaApi.getArea({
        params: { id: params.areaId },
      });
      // For the breadcrumb's leaf (#Q3408). See `currentAreaAtom`.
      this.alepha.store.set(currentAreaAtom, area);
      return { area };
    },
    onLeave: () => {
      this.alepha.store.set(currentAreaAtom, undefined);
    },
    // A deleted or foreign area is a 404, like the sibling detail routes,
    // not the generic error page.
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return createElement(NotFound, { style: { height: "100%" } });
      }
    },
  });

  /**
   * The capability pages: each one's Features tab, the options that change
   * how it behaves. The masters and the options that add a sidebar entry are
   * on `projectSettingsCapabilities` since #Q2565, and Support, which has no
   * option, lost its page there.
   *
   * ⚠️ **`$page` renames are not typecheck-protected.**
   * `projectSettingsSections.ts` carries these names as plain strings, and
   * `app-routes.spec.ts` is what turns a missed one into a red test rather
   * than a dead link.
   */
  projectSettingsWork = $pageProjectSettings({
    name: "projectSettingsWork",
    path: "/work",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Quests`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsWorkPage.tsx"),
  });

  /**
   * Plan > Requirements (#Q4259): the Plan options Requirements adds, listed
   * while the `requirements` option is on.
   */
  projectSettingsRequirements = $pageProjectSettings({
    name: "projectSettingsRequirements",
    path: "/work/requirements",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Requirements`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsRequirementsPage.tsx"),
  });

  /**
   * Quests > Tags (#Q4061): a palette colour per quest tag.
   */
  projectSettingsTagColors = $pageProjectSettings({
    name: "projectSettingsTagColors",
    path: "/work/tags",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Tags`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsTagColors.tsx"),
  });

  /**
   * Quests > Feedback (#Q4725, #Q6488): what comes into the project from
   * outside, one section per module that registers one (`SettingsEntriesRegistry`):
   * Plan's trusted reporters, Ship's Errors on `#errors`. With no section for
   * this project or this reader the tab is not listed, and a link to it opens
   * the first tab rather than an empty page.
   */
  projectSettingsFeedback = $pageProjectSettings({
    name: "projectSettingsFeedback",
    path: "/work/feedback",
    loader: async ({ url }): Promise<void> => {
      const project = this.alepha.store.get(currentProjectAtom);
      if (this.settingsEntries.sections(project).length === 0) {
        throw new Redirection({
          redirect: url.pathname.replace(/\/feedback\/?$/, ""),
        });
      }
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Feedback`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsEntriesPage.tsx"),
  });

  /**
   * Quests > Kanban: the board's columns.
   */
  projectSettingsBoard = $pageProjectSettings({
    name: "projectSettingsBoard",
    path: "/work/board",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Kanban`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsBoardPage.tsx"),
  });

  /**
   * The query `route` reads: the URL, narrowed to the filters the tab declares.
   */
  protected reportsQuery(route: string, url: ReportsUrl) {
    return this.reportsUrl.toQuery(url, this.reportsTabs.honours(route));
  }

  reportsFlow = $page({
    parent: this.core.projectReports,
    name: "reportsFlow",
    prefetch: true,
    path: "/flow",
    schema: { query: reportsUrlSchema },
    lazy: () => import("./components/project/reports/ReportsFlow.client.tsx"),
    loader: async ({ query }) => ({
      url: query,
      flow: await this.projectReportsApi.getReportsFlow(
        {
          params: {
            id: this.alepha.store.get(currentProjectAtom)?.id ?? -1,
          },
          query: this.reportsQuery("reportsFlow", query),
        },
        this.reportsUrl.options,
      ),
    }),
  });

  reportsReleases = $page({
    parent: this.core.projectReports,
    name: "reportsReleases",
    prefetch: true,
    path: "/releases",
    schema: { query: reportsUrlSchema },
    lazy: () =>
      import("./components/project/reports/ReportsReleases.client.tsx"),
    loader: async ({ query }) => ({
      url: query,
      releases: await this.projectReportsApi.getReportsReleases(
        {
          params: {
            id: this.alepha.store.get(currentProjectAtom)?.id ?? -1,
          },
          query: this.reportsQuery("reportsReleases", query),
        },
        this.reportsUrl.options,
      ),
    }),
  });

  reportsFeedback = $page({
    parent: this.core.projectReports,
    name: "reportsFeedback",
    prefetch: true,
    path: "/feedback",
    schema: { query: reportsUrlSchema },
    lazy: () =>
      import("./components/project/reports/ReportsFeedback.client.tsx"),
    loader: async ({ query }) => {
      const feedback = await this.projectReportsApi.getReportsFeedback(
        {
          params: {
            id: this.alepha.store.get(currentProjectAtom)?.id ?? -1,
          },
          query: this.reportsQuery("reportsFeedback", query),
        },
        this.reportsUrl.options,
      );
      this.reportsUrl.offer({
        page: feedback.pages.map((page) => ({ value: page, label: page })),
      });
      return { url: query, feedback };
    },
  });

  /**
   * The addresses tabs had before #E255. They stay for the links people hold,
   * like `reportsQuality`.
   */
  reportsPlanning = $page({
    parent: this.core.projectReports,
    name: "reportsPlanning",
    path: "/planning",
    component: RedirectPage,
    loader: async ({ url }) => this.movedReport("releases", url),
  });

  reportsSupport = $page({
    parent: this.core.projectReports,
    name: "reportsSupport",
    path: "/support",
    component: RedirectPage,
    loader: async ({ url }) => this.movedReport("feedback", url),
  });

  reportsBacklog = $page({
    parent: this.core.projectReports,
    name: "reportsBacklog",
    path: "/backlog",
    component: RedirectPage,
    loader: async ({ url }) => this.movedReport("flow", url),
  });

  reportsQuests = $page({
    parent: this.core.projectReports,
    name: "reportsQuests",
    path: "/quests",
    component: RedirectPage,
    loader: async ({ url }) => this.movedReport("flow", url),
  });

  reportsTeam = $page({
    parent: this.core.projectReports,
    name: "reportsTeam",
    path: "/team",
    component: RedirectPage,
    loader: async ({ url }) => this.movedTeam(url),
  });

  reportsMembers = $page({
    parent: this.core.projectReports,
    name: "reportsMembers",
    path: "/members",
    component: RedirectPage,
    loader: async ({ url }) => this.movedTeam(url),
  });

  /**
   * What the members' own tab became: Agents, which a project with Prompts off
   * does not have.
   */
  protected movedTeam(url: URL): void {
    this.movedReport(
      hasCapability(this.alepha.store.get(currentProjectAtom), "prompts")
        ? "agents"
        : "",
      url,
    );
  }

  /**
   * Sends a tab's old address to the one that replaced it, with its period and
   * its filters.
   */
  protected movedReport(tab: string, url: URL): void {
    throw new Redirection({
      redirect: `/${this.alepha.store.get(currentProjectAtom)?.slug ?? ""}/reports/${tab}${url.search}`,
    });
  }

  projectFeedbackRequest = $page({
    parent: this.core.layout,
    name: "projectFeedbackRequest",
    // Shares the root param node with `project`, so the param MUST be named
    // `projectSlug` here too — one name per tree position. Stays a top-level
    // route rather than a child of `project` so it keeps NO membership guard.
    path: "/:projectSlug/request",
    schema: {
      params: z.object({ projectSlug: z.string() }),
    },
    head: { title: "Submit feedback › Alepha Lore" },
    // Deliberately unguarded: an anonymous visitor gets the sign-in CTA rather
    // than a redirect, because this is the URL third-party "report a bug"
    // buttons link to. So it server-renders — the draft autofill it does on
    // mount is `useEffect`-only and survives hydration.
    lazy: () =>
      import("./components/project/feedback/ProjectFeedbackRequest.tsx"),
  });
}
