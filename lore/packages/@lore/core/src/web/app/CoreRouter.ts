import { $inject, Alepha, z } from "alepha";
import type { RealmController } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $page, ReactRouter, Redirection } from "alepha/react/router";
import { $secure } from "alepha/security";
import { isHttpError, NotFoundError } from "alepha/server";
import { $client } from "alepha/server/links";
import { createElement } from "react";

import type { HomeController } from "../../api/controllers/HomeController.ts";
import type { InvitationController } from "../../api/controllers/InvitationController.ts";
import type { ProjectController } from "../../api/controllers/ProjectController.ts";
import type { ProjectDashboardController } from "../../api/controllers/ProjectDashboardController.ts";
import type { ProjectGitHubController } from "../../api/controllers/ProjectGitHubController.ts";
import type { ReportsSummaryController } from "../../api/controllers/ReportsSummaryController.ts";
import type { HomeBoardResource } from "../../api/schemas/homeBoardSchema.ts";
import { reportsUrlSchema } from "../../api/schemas/reportsUrlSchema.ts";
import { $pageProject, $pageProjectSettings } from "./$pageProject.ts";
import { currentProjectAtom } from "./atoms/currentProjectAtom.ts";
import { dashboardWindowAtom } from "./atoms/dashboardWindowAtom.ts";
import { projectDashboardAtom } from "./atoms/projectDashboardAtom.ts";
import { realmSettingsAtom } from "./atoms/realmSettingsAtom.ts";
import { isOAuthReturnTarget } from "./components/auth/oauthReturnTarget.ts";
import ErrorPage from "./components/shared/ErrorPage.tsx";
import NotFoundPage from "./components/shared/NotFoundPage.tsx";
import { ProjectRouter } from "./ProjectRouter.ts";
import { ReportsTabRegistry } from "./registries/ReportsTabRegistry.ts";
import { storeHomeOverview } from "./services/homeOverviewWrite.ts";
import { hasCapability } from "./services/projectCapabilities.ts";
import { canInProject } from "./services/projectRank.ts";
import { ReportsUrlQuery } from "./services/ReportsUrlQuery.ts";

/**
 * Core's pages (#E75, #Q2611): the root layout and the pages every Lore has
 * whatever its modules, sign-in, home, project creation, and the project's
 * dashboard, activity, reports shell, inbox and core settings. A module's
 * page mounts under one of these with `parent:` (`$pageProject`, or
 * `parent: core.layout`), so this router names no module page.
 */
export class CoreRouter {
  alepha = $inject(Alepha);
  projectApi = $client<ProjectController>();
  invitationApi = $client<InvitationController>();
  projectDashboardApi = $client<ProjectDashboardController>();
  router = $inject(ReactRouter);
  projectRouter = $inject(ProjectRouter);
  realmApi = $client<RealmController>();
  githubApi = $client<ProjectGitHubController>();
  homeApi = $client<HomeController>();
  dateTime = $inject(DateTimeProvider);

  reportsTabs = $inject(ReportsTabRegistry);
  reportsUrl = $inject(ReportsUrlQuery);
  reportsSummaryApi = $client<ReportsSummaryController>();
  protected pendingHomeBoard?: {
    promise: Promise<HomeBoardResource | undefined>;
    at: number;
  };

  layout = $page({
    children: () => [
      this.home,
      this.login,
      this.oauthContinue,
      this.githubConnect,
      this.register,
      this.resetPassword,
      this.projectRouter.project,
      this.projectCreate,
      // A module's top-level page (the feedback request form) mounts here
      // with `parent: core.layout`.
      this.notFound,
    ],
    // No `ssr` here on purpose. The shell is shared by anonymous pages (home,
    // login, register) and guarded ones, so the rendering mode belongs to each
    // page: the guarded ones carry `$secure` and derive CSR from it, and the
    // public ones keep real HTML for crawlers.
    lazy: () => import("./components/Layout.tsx"),
    loader: async ({ user, url }) => {
      if (user) {
        const overview = this.projectApi.getHomeOverview();
        // On Home (`/`), start `getHomeBoard` in the same tick as
        // `getHomeOverview` so `BatchCollector` sends both in ONE
        // `POST /api/_batch` round trip instead of waiting for `layout.loader`
        // to resolve before `home.loader` runs (#Q4966). Browser-only so
        // concurrent SSR requests never share `pendingHomeBoard`.
        const onHome =
          this.alepha.isBrowser() &&
          (url.pathname === "/" || url.pathname === "");
        this.pendingHomeBoard = onHome
          ? {
              promise: this.homeApi.getHomeBoard().catch(() => undefined),
              at: this.dateTime.nowMillis(),
            }
          : undefined;
        try {
          storeHomeOverview(this.alepha, await overview);
        } catch (error) {
          this.pendingHomeBoard = undefined;
          throw error;
        }
      }
    },
    errorHandler: (error, state) => {
      if (isHttpError(error, 401) && state.url.pathname !== "/auth/login") {
        return new Redirection({
          redirect: `/auth/login?redirect=${encodeURIComponent(state.url.pathname)}`,
        });
      }

      if (!this.alepha.isProduction()) {
        return;
      }

      return createElement(ErrorPage);
    },
  });

  // -------------------------------------------------------------------------------------------------------------------

  // -------------------------------------------------------------------------------------------------------------------

  login = $page({
    path: "/auth/login",
    name: "login",
    head: { title: "Sign in › Alepha Lore" },
    lazy: () => import("./components/auth/AuthLoginPage.tsx"),
    /**
     * ⚠️ Declared for the bridge below, which read `query.redirect_uri` for
     * months without it and so never once fired: a loader's `query` holds
     * only what this schema declares (see the note on `register`). Every
     * sign-in on the way to a consent screen landed on the home page.
     * `test/oauth-login-bridge.spec.ts` renders the page through the router
     * so the decode in between is part of what it checks.
     */
    schema: {
      query: z.object({
        redirect_uri: z.text({ maxLength: 2048 }).optional(),
        redirect: z.text({ maxLength: 2048 }).optional(),
      }),
    },
    loader: async ({ query }) => {
      // OAuth bridge. The Alepha OAuth `authorize` endpoint and its device
      // approval page redirect unauthenticated users here with
      // `?redirect_uri=`, but `AuthLogin` reads `?redirect` and SPA-pushes to
      // it after sign-in — and an SPA push cannot reach a server-rendered
      // route. Translate the param and aim `?redirect` at the
      // `/oauth/continue` bridge page, which hard-navigates back once
      // authenticated.
      const redirectUri = query.redirect_uri;
      if (isOAuthReturnTarget(redirectUri) && !query.redirect) {
        const bridge = `/oauth/continue?to=${encodeURIComponent(redirectUri)}`;
        throw new Redirection({
          redirect: `/auth/login?redirect=${encodeURIComponent(bridge)}`,
        });
      }
      const realmConfig = await this.realmApi.getRealmConfig();
      return { realmConfig };
    },
  });

  oauthContinue = $page({
    path: "/oauth/continue",
    name: "oauthContinue",
    head: { title: "Connecting › Alepha Lore" },
    lazy: () => import("./components/auth/OAuthContinuePage.tsx"),
  });

  /**
   * Where GitHub sends a member back after installing the instance's App
   * for a project (#Q4362): the App's callback URL. `github` is a reserved
   * slug for it.
   */
  githubConnect = $page({
    path: "/github/connect",
    name: "githubConnect",
    head: { title: "GitHub › Alepha Lore" },
    use: [$secure()],
    lazy: () => import("./components/github/GitHubConnectPage.tsx"),
    schema: {
      query: z.object({
        state: z.text({ maxLength: 200 }).optional(),
        code: z.text({ maxLength: 100 }).optional(),
        installation_id: z.text({ maxLength: 20 }).optional(),
        setup_action: z.text({ maxLength: 20 }).optional(),
      }),
    },
    /**
     * GitHub's code is handed over HERE, once per navigation: an effect in
     * the page ran twice under React's development remount, and the second
     * call found the state used. The answer, or the refusal, is the page.
     */
    loader: async ({ query }) => {
      const installationId = Number(query.installation_id);
      const setupAction = query.setup_action;
      try {
        const result = await this.githubApi.completeGitHubInstall({
          body: {
            state: query.state ?? "",
            ...(query.code ? { code: query.code } : {}),
            ...(Number.isInteger(installationId) && installationId > 0
              ? { installationId }
              : {}),
            ...(setupAction === "install" ||
            setupAction === "update" ||
            setupAction === "request"
              ? { setupAction }
              : {}),
          },
        });
        return { result };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  });

  register = $page({
    path: "/auth/register",
    name: "register",
    head: { title: "Sign up › Alepha Lore" },
    lazy: () => import("./components/auth/AuthRegisterPage.tsx"),
    /**
     * ⚠️ A loader's `query` holds ONLY what this schema declares, and is `{}`
     * otherwise. Nothing says so: an undeclared param reads as `undefined`,
     * the loader takes its no-token branch, and the page renders the ordinary
     * register form as if the link had carried nothing. It cost an hour here.
     * (`useRouter().query` inside the component is the raw URL query and is
     * unaffected, which is exactly what makes the difference invisible.)
     */
    schema: {
      query: z.object({
        invitation: z.text({ maxLength: 512 }).optional(),
      }),
    },
    /**
     * `?invitation=` carries the secret from the invite mail, and it is read
     * HERE rather than in the component because the answer decides what the
     * page is: a form for a stranger the realm would otherwise refuse, a
     * "sign in instead" for somebody who already has an account, or one of
     * four dead-end explanations. Resolving it after mount would render the
     * wrong one of those first.
     *
     * Behind a `catch`: an unreadable preview leaves `invitation` undefined
     * and the page falls back to the ordinary register form, which is the
     * behaviour that existed before the token did.
     */
    loader: async ({ query }) => {
      const token = query.invitation;
      const [realmConfig, invitation] = await Promise.all([
        this.realmApi.getRealmConfig(),
        token
          ? this.invitationApi
              .previewInvitationToken({ body: { token } })
              .catch(() => undefined)
          : undefined,
      ]);
      return { realmConfig, invitation, invitationToken: token };
    },
  });

  resetPassword = $page({
    path: "/auth/reset-password",
    name: "resetPassword",
    head: { title: "Reset password › Alepha Lore" },
    lazy: () => import("./components/auth/AuthResetPasswordPage.tsx"),
    loader: async () => {
      const realmConfig = await this.realmApi.getRealmConfig();
      return { realmConfig };
    },
  });

  home = $page({
    path: "/",
    viewTransition: ({ url }) =>
      url.pathname === "/new-project" ? { exit: "fade-scale-out" } : undefined,
    lazy: () => import("./components/home/Home.tsx"),
    /**
     * The realm's signup switch for an anonymous visitor, the board for a
     * signed-in one.
     *
     * The board (bars, last activity, open counts) is deferred: the momentum
     * half is an HTTP call into Analytics Engine, and a slow one must not hold
     * the page. `.catch` because a board that failed costs those three and
     * must not reach `errorHandler`: `HomeBoard` then fetches it itself.
     *
     * ⚠️ It runs on ENTRY only, and whatever is added here must keep that
     * shape: a loader that revalidates on its own dependencies is the
     * QuestGraph incident (folio #1057).
     */
    loader: async ({ user }) => {
      if (user) {
        const pending = this.pendingHomeBoard;
        this.pendingHomeBoard = undefined;
        const fresh =
          pending && this.dateTime.nowMillis() - pending.at < 5_000
            ? pending.promise
            : undefined;
        const board =
          fresh ?? this.homeApi.getHomeBoard().catch(() => undefined);
        return { board };
      }
      // An anonymous visitor gets the hero, whose primary button is the
      // only thing on the page. Which button that should be depends on
      // whether signups are open, so the answer has to be here rather than
      // in a client fetch that lands after the first paint and swaps the
      // CTA under the cursor. `getRealmConfig` carries an `$etag`, so a
      // returning visitor pays a 304.
      const realmConfig = await this.realmApi
        .getRealmConfig()
        .catch(() => undefined);
      this.alepha.store.set(realmSettingsAtom, {
        registrationAllowed:
          realmConfig?.settings.registrationAllowed !== false,
      });
      return {};
    },
  });

  projectCreate = $page({
    path: "/new-project",
    use: [$secure()],
    head: { title: "New project › Alepha Lore" },
    viewTransition: { enter: "fade-in" },
    lazy: () => import("./components/project/ProjectCreate.tsx"),
  });

  /**
   * The project's board, and the page you land on when you open a project.
   *
   * ⚠️ **It renders here; it does not redirect here**, and nothing may
   * redirect to it. This router has said so twice and both prohibitions were
   * paid for: a loader redirect on the project root is the shape #156 was
   * about, where a page could not tell "nobody has chosen yet" from "we are
   * leaving" and every sidebar link went dead, and a per-project "which page
   * do I open on" setting is the one feedback #2066 rejected. The board owns
   * `/` by BEING the page at `/`.
   *
   * ⚠️ **No capability gate and no permission gate**, unlike `projectQuests`
   * one route over, which 404s on both. Every project lands here whatever it
   * has turned on - a Remember-only one included, which lands on the empty
   * state - and a gate on the project root would lock people out of their own
   * project.
   *
   * The loader reads the whole board, values included, in one request
   * (`getProjectDashboard`): the stored cards, or the default board computed
   * from the project's capabilities and data when it has none (#E77). The
   * page does not fetch again on mount. It catches to an empty board rather
   * than failing the route: a board that could not be read costs a board,
   * and this is the page the project opens on.
   */
  projectDashboard = $pageProject({
    path: "/",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Dashboard`,
    }),
    lazy: () => import("./components/project/dashboard/ProjectDashboard.tsx"),
    loader: async () => this.loadDashboard(""),
  });

  /**
   * One named dashboard of the project (#E127, #Q3300), on the same page as
   * the root. `/:project` stays the first dashboard; this answers every
   * dashboard by its slug, the first's included, so a link opens the same
   * board for another member.
   *
   * The param is `dashboardSlug`, not `slug`, for the reason `projectEpic`'s
   * `epicNumber` gives: route params must be unique across the table.
   *
   * ⚠️ Nothing redirects, here either: the first dashboard named by its slug
   * renders, it is not sent to the root (see {@link projectDashboard}).
   */
  projectDashboardNamed = $pageProject({
    path: "/dashboards/:dashboardSlug",
    schema: {
      params: z.object({ dashboardSlug: z.string() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Dashboard`,
    }),
    lazy: () => import("./components/project/dashboard/ProjectDashboard.tsx"),
    loader: async ({ params }) => this.loadDashboard(params.dashboardSlug),
  });

  /**
   * The loader both dashboard routes share: the whole board, values
   * included, and the project's dashboards, in the one request a load makes.
   *
   * An unknown slug is the 404 page. A read that fails for any other reason
   * costs a board and not the route, as it always has: this is the page the
   * project opens on.
   */
  protected async loadDashboard(
    dashboardKey: string,
  ): Promise<{ dashboardKey: string }> {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    // An archived project has no board to read (#Q2662): the page renders
    // its notice, and nothing redirects.
    if (project.archivedAt) {
      this.alepha.store.set(projectDashboardAtom, {
        projectId: project.id,
        dashboardKey,
        cards: [],
        values: [],
      });
      return { dashboardKey };
    }
    // Stored cards when there are any, else the computed default (#Q2652)
    // on the first dashboard.
    const board = await this.projectDashboardApi
      .getProjectDashboard({
        params: { projectId: project.id },
        query: {
          window: this.alepha.store.get(dashboardWindowAtom).days,
          dashboard: dashboardKey || undefined,
        },
      })
      .catch((error: unknown) => {
        if (dashboardKey && isHttpError(error, 404)) {
          throw new NotFoundError("Dashboard not found");
        }
        return undefined;
      });
    this.alepha.store.set(projectDashboardAtom, {
      projectId: project.id,
      dashboardKey,
      dashboard: board?.dashboard,
      dashboards: board?.dashboards,
      computed: board?.computed,
      dormantSince: board?.dormantSince,
      cards: board?.cards ?? [],
      values: board?.values,
      refreshedAt: board?.refreshedAt,
    });
    return { dashboardKey };
  }

  /**
   * What moved in this project: every recorded write, newest first.
   *
   * ⚠️ **Moved off `/` when the dashboard took the project root**, exactly as
   * Quests moved off it when Activity took it. It sits at `/activity`, a
   * SIBLING of every other project surface, and every caller reaches it by
   * NAME - so the path change touched no call site and a bare
   * `/:projectSlug` bookmark now lands on the board.
   *
   * What it used to argue here, and which is still true of Activity itself:
   * it is the one surface that says something whatever a project has turned
   * on, which is why it is Core and carries no capability gate. That is no
   * longer a reason for it to own the root, because the board is true of
   * every project too and answers a question rather than listing events.
   *
   * Its loader only checks the `activity` switch (#Q4007): `ProjectActivityPage`
   * fetches its own window and re-fetches on demand, because the window is a
   * control on the page rather than a property of the URL.
   */
  projectActivity = $pageProject({
    path: "/activity",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Activity`,
    }),
    lazy: () => import("./components/project/activity/ProjectActivityPage.tsx"),
    // A page under a switch that is off does not exist (#Q4007).
    loader: async () => this.requireCapability("activity", "Activity"),
  });

  projectReports = $pageProject({
    path: "/reports",
    schema: { query: reportsUrlSchema },
    // Each tab is its module's page, mounted with `parent: core.projectReports`
    // and offered by `ReportsTabRegistry` (#E75, #Q2611).
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Reports`,
    }),
    lazy: () => import("./components/project/reports/ReportsLayout.tsx"),
    loader: async ({ query }) => {
      this.requireCapability("reports", "Reports");
      return { query };
    },
  });

  /**
   * 404 unless the current project has this capability on (#Q4007): the
   * rule every capability's pages follow, Chat's included.
   */
  protected requireCapability(
    key: "activity" | "reports",
    name: string,
  ): Record<string, never> {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    if (!hasCapability(project, key)) {
      throw new NotFoundError(`${name} is not enabled for this project`);
    }
    return {};
  }

  /**
   * The first tab (#Q2999): every enabled capability's period, against the
   * previous one, so it always compares.
   */
  reportsSummary = $page({
    parent: this.projectReports,
    name: "reportsSummary",
    prefetch: true,
    path: "/",
    schema: { query: reportsUrlSchema },
    lazy: () =>
      import("./components/project/reports/ReportsSummary.client.tsx"),
    loader: async ({ query }) => {
      const project = this.alepha.store.get(currentProjectAtom);
      const projectId = project?.id ?? -1;
      return {
        url: query,
        tabs: this.reportsTabs.tabs(project).map((tab) => tab.route),
        summary: await this.reportsSummaryApi.getReportsSummary({
          params: { id: projectId },
          query: this.reportsUrl.toQuery(
            query,
            this.reportsTabs.honours("reportsSummary"),
          ),
        }),
      };
    },
  });

  // -------------------------------------------------------------------------------------------------------------------
  // Folios — project-scoped markdown notes ("folios")
  // -------------------------------------------------------------------------------------------------------------------

  projectSettingsBanner = $pageProjectSettings({
    name: "projectSettingsBanner",
    path: "/",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › General`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsGeneralPage.tsx"),
  });

  /**
   * General > Capabilities: every master switch, and the options that add a
   * sidebar entry (#Q2565). The only page that turns a capability back on,
   * since an off capability's own settings section leaves the sidebar.
   */
  projectSettingsCapabilities = $pageProjectSettings({
    name: "projectSettingsCapabilities",
    path: "/capabilities",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Capabilities`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsCapabilitiesPage.tsx"),
  });

  projectSettingsMembers = $pageProjectSettings({
    name: "projectSettingsMembers",
    path: "/members",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Members`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsMembersPage.tsx"),
  });

  /**
   * What each rank in this project may do (epic #E39).
   *
   * No loader: the page fetches four things that belong to it alone - the
   * permission catalogue, the ranks, the members holding them and the presets
   * - and none of them is read anywhere else, so putting them in the layout's
   * loader would make every other settings page pay for this one.
   *
   * Guarded on `rank:manage`, unlike the other settings routes: every read
   * the page makes (the ranks, the catalogue, the presets) is `rank:manage`,
   * so without the guard a member who typed the URL got the editor's chrome,
   * a live "Create rank" button, an empty matrix and a 403 toast per read.
   * The server refuses every write either way; this answers 404 instead.
   */
  projectSettingsRanks = $pageProjectSettings({
    name: "projectSettingsRanks",
    path: "/ranks",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Ranks`,
    }),
    loader: async () => {
      if (
        !canInProject(this.alepha.store.get(currentProjectAtom), "rank:manage")
      ) {
        throw new NotFoundError("Ranks are not available for this rank");
      }
    },
    lazy: () =>
      import("./components/project/settings/ProjectSettingsRanksPage.tsx"),
  });

  /**
   * Settings > Notifications (#Q3892): who is told about what, by event and
   * resource. Every member opens it: a member without
   * `subscription:manage` sees and edits their own rows only.
   */
  projectSettingsNotifications = $pageProjectSettings({
    name: "projectSettingsNotifications",
    path: "/notifications",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Notifications`,
    }),
    lazy: () =>
      import("./components/project/settings/notifications/ProjectSettingsNotificationsPage.tsx"),
  });

  /**
   * Settings > Notifications > Channels (#Q3891, #Q3900): the project's
   * Discord channels and webhook endpoints.
   */
  projectSettingsNotificationChannels = $pageProjectSettings({
    name: "projectSettingsNotificationChannels",
    path: "/notifications/channels",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Channels`,
    }),
    lazy: () =>
      import("./components/project/settings/notifications/ProjectSettingsNotificationChannelsPage.tsx"),
  });

  notFound = $page({
    path: "/*",
    component: NotFoundPage,
  });
}
