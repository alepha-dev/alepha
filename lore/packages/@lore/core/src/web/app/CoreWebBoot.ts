import { $hook, $inject, Alepha } from "alepha";
import { $head, type Head } from "alepha/react/head";
import { ReactRouter, Redirection } from "alepha/react/router";
import { $manifest, $robots } from "alepha/react/sitemap";
import { currentUserAtom } from "alepha/security";
import { isHttpError } from "alepha/server";

import { ReportsFormat } from "./components/project/reports/kit/ReportsFormat.ts";
import { AssistantSuggestionRegistry } from "./registries/AssistantSuggestionRegistry.ts";
import { ReportsTabRegistry } from "./registries/ReportsTabRegistry.ts";
import { ProjectTrail } from "./services/ProjectTrail.ts";
import { ReportsCsv } from "./services/ReportsCsv.ts";
import { ReportsUrlQuery } from "./services/ReportsUrlQuery.ts";

/**
 * What core's web side does at boot, kept out of `CoreRouter` (#Q3400).
 *
 * A class holding pages beside a `$hook`, a boot primitive or a registration
 * in its constructor is created at boot; one holding only pages can be
 * created on the first page request that needs it. So `CoreRouter` keeps its
 * pages, and its boot work lives here, registered by `LoreCoreWeb` beside it:
 *
 * - the 401 redirect to the sign-in page, a browser-only hook;
 * - the global head, `robots.txt` and the web app manifest, which every page
 *   reads whichever router it belongs to;
 * - the Overview tab of the reports shell;
 * - the reports services that components reach through `useInject`, which
 *   cannot construct a service once the container is locked.
 */
export class CoreWebBoot {
  protected readonly alepha = $inject(Alepha);
  protected readonly router = $inject(ReactRouter);
  protected readonly reportsTabs = $inject(ReportsTabRegistry);
  protected readonly suggestions = $inject(AssistantSuggestionRegistry);
  protected readonly trail = $inject(ProjectTrail);

  // Read by components through `useInject`, so they exist before the lock.
  protected readonly reportsUrl = $inject(ReportsUrlQuery);
  protected readonly reportsCsv = $inject(ReportsCsv);
  protected readonly reportsFormat = $inject(ReportsFormat);

  constructor() {
    this.reportsTabs.register({
      route: "reportsOverview",
      labelKey: "project.reports.nav.overview",
      order: 5,
      filters: ["period", "compare"],
    });
    // Reports' own prompts for the assistant (#Q3585): every tab of it.
    this.suggestions.register({
      routes: (name) => name === "projectReports" || name.startsWith("reports"),
      keys: [
        "assistant.suggest.reports.week",
        "assistant.suggest.reports.slow",
        "assistant.suggest.reports.summary",
      ],
    });
  }

  /**
   * A request refused with a 401 in the browser sends the visitor to the
   * sign-in page, carrying where they were.
   *
   * Not from the sign-in and register pages: a 401 there answers what the
   * person just typed (a wrong code, or a right one whose account still owes
   * a name), and leaving would throw their step away (#Q6523).
   */
  protected readonly onFetchError = $hook({
    on: "client:request:error",
    handler: async ({ error }) => {
      if (!this.alepha.isBrowser() || !isHttpError(error, 401)) return;

      const loginPath = this.router.path("login");
      const signingIn = new Set<string>([
        loginPath,
        this.router.path("register"),
      ]);
      // The first page of an app shell, which no server rendered, loads with
      // none committed: a push would wait for that page while it waits for
      // the push, so its own loader is what redirects (#Q6189).
      const pathname = this.router.state?.url.pathname;
      if (pathname === undefined) {
        const redirect = window.location.pathname;
        if (signingIn.has(redirect)) return;
        this.alepha.store.set(currentUserAtom, undefined);
        throw new Redirection({
          redirect: `${loginPath}?redirect=${encodeURIComponent(redirect)}`,
        });
      }

      if (!signingIn.has(pathname)) {
        this.alepha.store.set(currentUserAtom, undefined);
        await this.router.push(loginPath as `/${string}`, {
          query: { redirect: pathname },
        });
      }
    },
  });

  /**
   * Every project page's title is its breadcrumb trail (#Q3408): "Acme ›
   * Hosts › ovh", the labels `ProjectView` draws, joined. One rule for the
   * whole subtree, computed by `ProjectTrail` after every page head has
   * merged, so a page's own `head.title` under this route no longer decides
   * the tab. Pages outside a project, and an error layer, keep their own.
   *
   * Here and not on `ProjectRouter`: a `$head` is global, every render reads
   * it, so its class is created at boot (#Q3404).
   */
  protected readonly trailTitle = $head({
    afterPages: ({ layers }) => {
      if (
        !layers.some((layer) => layer.name === "project") ||
        layers.some((layer) => layer.error)
      ) {
        return undefined;
      }
      const page = layers[layers.length - 1];
      const title = this.trail.title(page?.name ?? "", page?.params ?? {});
      return title ? { title } : undefined;
    },
  });

  /**
   * Search engines index the home page alone (#Q6188). Every other page needs
   * an account, so a crawler gets an empty shell under the site's title, for
   * an unknown URL as for a quest linked from a public commit.
   *
   * Named by what may be indexed: a page added later, an error, and a page a
   * module mounts are kept out without anyone remembering to.
   */
  protected readonly indexing = $head({
    afterPages: ({ layers }) => {
      const page = layers[layers.length - 1];
      if (page?.name === "home" && !layers.some((layer) => layer.error)) {
        return undefined;
      }
      return { meta: [{ name: "robots", content: "noindex" }] };
    },
  });

  protected readonly head = $head(() => {
    const head: Head = {
      title: "Alepha Lore",
      description:
        "Alepha Lore - planning, memory and operations for builders and their agents.",
      // What a chat app or a social network shows when a Lore link is pasted.
      // Square, so the card stays a summary: a large card crops it.
      image: "/logo-512x512.png",
      imageWidth: 512,
      imageHeight: 512,
      imageAlt: "Alepha Lore",
      siteName: "Alepha Lore",
      twitter: { card: "summary" },
    };

    head.link = [
      {
        rel: "icon",
        href: "/favicon.png",
        type: "image/png",
        media: "(prefers-color-scheme: dark)",
      },
      {
        rel: "icon",
        href: "/favicon-light.png",
        type: "image/png",
        media: "(prefers-color-scheme: light)",
      },
      // What a favicon lookup that takes the largest icon finds, such as an
      // MCP client drawing Lore's connector (#Q4405): the og logo on Lore's dark
      // background, so it reads on a light list too. `/favicon.ico` and
      // `/apple-touch-icon.png` are the same image.
      {
        rel: "icon",
        href: "/icon-512x512.png",
        type: "image/png",
        sizes: "512x512",
      },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ];

    head.meta = [
      { name: "theme-color", content: "#010409" },
      {
        name: "keywords",
        content:
          "Alepha Lore, project management, task tracking, knowledge management, deploys, uptime monitoring, error tracking, MCP, AI agents, quests, open-source",
      },
    ];

    return head;
  });

  /**
   * A self-hosted Lore has its own `PUBLIC_URL`, or none, and answers for its
   * own host. Nothing is disallowed on purpose: a crawler that may not fetch a
   * page never reads its `noindex` (`indexing` above), and can still list its
   * URL.
   */
  protected readonly robots = $robots();

  protected readonly manifest = $manifest({
    name: "Lore",
    shortName: "Lore",
    description:
      "Alepha Lore: planning memory, telemetry and deployments for Alepha applications.",
    display: "standalone",
    startUrl: "/",
    backgroundColor: "#010409",
    themeColor: "#010409",
    orientation: "portrait",
    icons: [{ src: "/logo-512x512.png", sizes: "512x512", type: "image/png" }],
    screenshots: [
      {
        src: "/screenshot-1.png",
        type: "image/png",
        sizes: "1280x605",
        formFactor: "wide",
        label: "App Overview",
      },
      {
        src: "/screenshot-2.png",
        type: "image/png",
        sizes: "365x800",
        formFactor: "narrow",
        label: "Quest Detail",
      },
    ],
  });
}
