import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import { $inject, Alepha } from "alepha";
import { OPTIONS } from "alepha/internal";
import { $dictionary, AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  $page,
  AlephaReactRouter,
  type PagePrimitive,
} from "alepha/react/router";
import { describe, expect, it } from "vitest";

import { $pageAdmin } from "../$pageAdmin.tsx";
import { uiFr } from "../../i18n/fr/uiFr.ts";
import type { NavMeta } from "../../shell/navTreeUtil.ts";
import { AdminRouter } from "../AdminRouter.tsx";
import { adminRouterOptionsAtom } from "../AdminRouterOptions.tsx";

/**
 * Reads the permission(s) a page's route gate actually enforces, the same
 * way `PagePrimitive.deriveCanFromGuards` does: walk `options.use`, find the
 * `$secure` middleware by its structural name (`alepha/react/router` cannot
 * import `alepha/security` to compare types), and read the permissions off
 * its metadata. Reading it back this way, rather than re-reading
 * `options.permission`, the value a page was built from, is what makes the
 * test catch a page whose `permission` was dropped: the route gate is the
 * thing that would actually change.
 */
const permissionsOf = (page: PagePrimitive): string[] => {
  const required: string[] = [];
  for (const middleware of page.options.use ?? []) {
    const metadata = middleware[OPTIONS];
    if (metadata?.name !== "$secure") {
      continue;
    }
    const permissions = (
      metadata.options as
        | { permissions?: Array<string | { name: string }> }
        | undefined
    )?.permissions;
    for (const permission of permissions ?? []) {
      required.push(
        typeof permission === "string" ? permission : permission.name,
      );
    }
  }
  return required;
};

/**
 * Registering `AdminRouter` must be the whole integration.
 *
 * Paths and names are asserted literally because they are a contract, not an
 * implementation detail. `$secure`'s redirect and `ButtonUser` both push a
 * route called `login`; `NavShell root="admin"` and `Spotlight root="admin"`
 * both anchor on the layout being named `admin`; and an application hanging
 * its own pages off this shell writes `/admin/...` paths against these.
 *
 * `:userId` rather than `:id` is deliberate. Param names must be unique
 * across the whole route table: two routes with different param names at the
 * same position silently lose the inner value, and `:id` is the name an
 * application is most likely to collide with.
 */
describe("AdminRouter", () => {
  const mount = async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    alepha.inject(AdminRouter);
    await alepha.start();
    return alepha
      .primitives($page)
      .map((page) => ({ path: page.options.path, name: page.name }));
  };

  it("mounts the shell and its sixteen pages", async () => {
    const pages = await mount();

    expect(pages).toEqual(
      expect.arrayContaining([
        { path: "/admin", name: "admin" },
        { path: "/", name: "dashboard" },
        { path: "/users", name: "users" },
        { path: "/users/:userId", name: "userDetail" },
        { path: "/sessions", name: "sessions" },
        { path: "/keys", name: "keys" },
        { path: "/jobs", name: "jobs" },
        { path: "/jobs/:jobName", name: "jobDetail" },
        { path: "/notifications", name: "notifications" },
        { path: "/audits", name: "audits" },
        { path: "/files", name: "files" },
        { path: "/parameters", name: "parameters" },
        { path: "/payments", name: "payments" },
        { path: "/webhooks", name: "webhooks" },
        { path: "/webhooks/:endpointId", name: "webhookDetail" },
        { path: "/analytics", name: "analytics" },
        { path: "/ai", name: "ai" },
      ]),
    );
  });

  it("gates every page on its documented permission", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    const router = alepha.inject(AdminRouter);
    await alepha.start();

    const expected: Array<[PagePrimitive, string[]]> = [
      [router.users, ["admin:user:read"]],
      [router.userDetail, ["admin:user:read"]],
      [router.sessions, ["admin:session:read"]],
      [router.keys, ["admin:api-key:read"]],
      [router.jobs, ["admin:job:read"]],
      [router.jobDetail, ["admin:job:read"]],
      [router.notifications, ["admin:notification:read"]],
      [router.audits, ["admin:audit:read"]],
      [router.files, ["admin:file:read"]],
      [router.parameters, ["admin:parameter:read"]],
      [router.payments, ["admin:payment:read"]],
      [router.webhooks, ["admin:webhook:read"]],
      [router.webhookDetail, ["admin:webhook:read"]],
      [router.analytics, ["admin:analytics:read"]],
      [router.ai, ["admin:ai:read"]],
    ];

    for (const [page, permissions] of expected) {
      expect(permissionsOf(page)).toEqual(permissions);
    }
  });

  it("never uses :id as a param name", async () => {
    const pages = await mount();
    expect(pages.map((it) => it.path)).not.toContain("/users/:id");
  });

  it("lets an application hang its own page off the shell", async () => {
    class ShopAdminRouter {
      protected readonly admin = $inject(AdminRouter);

      products = $page({
        parent: this.admin.layout,
        path: "/products",
        nav: { label: "Catalogue", group: "Commerce", order: 100 },
        component: () => "products",
      });
    }

    const alepha = Alepha.create().with(AlephaReactRouter);
    alepha.inject(AdminRouter);
    alepha.with(ShopAdminRouter);
    await alepha.start();

    const products = alepha
      .primitives($page)
      .find((page) => page.name === "products");

    expect(products).toBeDefined();
    expect(products!.options.parent).toBe(alepha.inject(AdminRouter).layout);
  });

  it("hides a page whose backing action the server does not offer", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    const router = alepha.inject(AdminRouter);
    await alepha.start();

    // Seed the link registry `can` actually consults: `findUsers` is
    // registered, `findAudits` deliberately is not.
    alepha.store.set("alepha.server.request.apiLinks", {
      actions: {
        findUsers: { path: "/users" },
      },
    });

    const usersCan = router.users.options.can;
    const auditsCan = router.audits.options.can;
    expect(usersCan).toBeDefined();
    expect(auditsCan).toBeDefined();

    // `has: () => true` is deliberate: it proves the permission side cannot
    // rescue either entry, since `can` now consults `LinkProvider` directly
    // and ignores the context it is called with entirely.
    //
    // The users module is registered: the entry belongs in the sidebar.
    expect(usersCan!({ has: () => true })).toBe(true);

    // The audits module is not: `findAudits` is absent from the registry, so
    // the entry goes, even though `admin:audit:read` (a permission-shaped
    // name) would be granted here, which is exactly why the permission alone
    // can never be the gate.
    expect(auditsCan!({ has: () => true })).toBe(false);
  });

  /**
   * The three built-in dashboard tiles (#Q3536), each gated on the action it
   * reads: a tile over a module the server does not offer is not rendered at
   * all, rather than rendering "n/a".
   */
  it("ships three built-in tiles, each gone when its action is not offered", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    const router = alepha.inject(AdminRouter);
    await alepha.start();
    const cards = () =>
      (
        router.dashboard.options.props as () => {
          cards: Array<{ id: string; order?: number; can?: () => boolean }>;
        }
      )().cards;

    expect(cards().map((card) => [card.id, card.order])).toEqual([
      ["users", 1000],
      ["connected", 1010],
      ["failed-audits", 1020],
    ]);

    const visible = () =>
      cards()
        .filter((card) => (card.can ? card.can() : true))
        .map((card) => card.id);

    alepha.store.set("alepha.server.request.apiLinks", { actions: {} });
    expect(visible()).toEqual([]);

    alepha.store.set("alepha.server.request.apiLinks", {
      actions: { getUserStats: { path: "/metadata/user-stats" } },
    });
    expect(visible()).toEqual(["users", "connected"]);

    alepha.store.set("alepha.server.request.apiLinks", {
      actions: {
        getUserStats: { path: "/metadata/user-stats" },
        findAudits: { path: "/audits" },
      },
    });
    expect(visible()).toEqual(["users", "connected", "failed-audits"]);
  });

  /**
   * An application's entry chunk holds this module and all it imports
   * statically, so every visitor downloads it (#Q6704): the route table, and
   * no component. `import type` and `import()` cost nothing there.
   */
  it("imports no component statically, only the route table", () => {
    const seen = new Set<string>();
    const packages = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      const imports = source.matchAll(
        /^(?:import|export) (?!type\b)[^;]*?from "([^"]+)";/gm,
      );
      for (const [, path] of imports) {
        if (path.startsWith(".")) visit(resolve(dirname(file), path));
        else packages.add(path);
      }
    };
    visit(resolve(import.meta.dirname, "../AdminRouter.tsx"));

    expect([...seen].map((file) => basename(file)).sort()).toEqual([
      "$pageNav.tsx",
      "AdminRouter.tsx",
      "AdminRouterOptions.tsx",
      "adminDashboardCards.ts",
    ]);
    expect([...packages].sort()).toEqual([
      "alepha",
      "alepha/react/i18n",
      "alepha/react/router",
      "alepha/security",
      "alepha/server/links",
      "lucide-react",
      "react",
    ]);
  });

  it("refuses options whose dashboard card reuses an id, when they are set", async () => {
    // Set before `start` by every app, so this is a startup failure.
    const alepha = Alepha.create().with(AlephaReactRouter);
    expect(() =>
      alepha.set(adminRouterOptionsAtom, {
        dashboardCards: [{ id: "users", title: "Mine", render: () => null }],
      }),
    ).toThrow("share the id 'users'");
    expect(() =>
      alepha.set(adminRouterOptionsAtom, {
        dashboardCards: [
          { id: "mine", title: "Mine", render: () => null },
          { id: "mine", title: "Again", render: () => null },
        ],
      }),
    ).toThrow("share the id 'mine'");
  });

  it("declares its tiles in code: no stored layout, and the built-ins can be dropped", async () => {
    // Set before the router reads it, as every app does (#Q3667).
    const alepha = Alepha.create().with(AlephaReactRouter);
    alepha.set(adminRouterOptionsAtom, {
      builtinDashboardCards: false,
      dashboardCards: [{ id: "orders", title: "Orders", render: () => null }],
    });
    const router = alepha.inject(AdminRouter);
    await alepha.start();

    expect(router.dashboard.options.loader).toBeUndefined();
    const cards = (
      router.dashboard.options.props as () => { cards: Array<{ id: string }> }
    )().cards;
    expect(cards.map((card) => card.id)).toEqual(["orders"]);
  });

  it("names every built-in tile, for its region's label", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    const router = alepha.inject(AdminRouter);
    await alepha.start();
    const cards = (
      router.dashboard.options.props as () => {
        cards: Array<{ id: string; title: string; titleKey?: string }>;
      }
    )().cards;
    for (const card of cards) {
      expect(card.title.length, card.id).toBeGreaterThan(0);
      expect(card.titleKey, card.id).toBeDefined();
    }
  });

  it("gates every admin page on an action, not only a permission", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    const router = alepha.inject(AdminRouter);
    await alepha.start();

    // An empty registry: no action exists for any page to be granted.
    alepha.store.set("alepha.server.request.apiLinks", { actions: {} });

    const pages = [
      router.users,
      router.userDetail,
      router.sessions,
      router.keys,
      router.jobs,
      router.jobDetail,
      router.notifications,
      router.audits,
      router.files,
      router.parameters,
      router.payments,
      router.webhooks,
      router.webhookDetail,
      router.analytics,
      router.ai,
    ];

    for (const page of pages) {
      expect(page.options.can).toBeDefined();
      // Simulate the `*`-wildcard admin from the bug report: every
      // permission-shaped name (colon in it) is granted, but no action name
      // is. A `can` derived only from `permission` (e.g. via `$page`'s
      // `deriveCanFromGuards` fallback) would answer `true` here, since the
      // permission it checks is exactly the kind of name this `has` grants,
      // which is why this must go false, and only does because `can` is
      // wired to a `$client` action independently of `permission`.
      expect(page.options.can!({ has: (name) => name.includes(":") })).toBe(
        false,
      );
    }
  });

  /**
   * The band is the whole mechanism behind "an application's own pages come
   * first". `useNavEntries` sorts groups by their smallest member, so the
   * built-ins staying at 1000 and up is what lets a `Commerce` or `Lore`
   * group at the conventional `order: 100` lead without configuring
   * anything. Renumber one entry down into the low hundreds and every
   * consumer's sidebar silently reshuffles.
   */
  it("parks every built-in nav entry in the reserved 1000+ band", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    alepha.inject(AdminRouter);
    await alepha.start();

    const grouped = alepha
      .primitives($page)
      .map((page) => page.options.nav)
      .filter((nav) => nav?.group !== undefined);

    expect(grouped.length).toBeGreaterThan(0);
    for (const nav of grouped) {
      expect(nav!.order).toBeGreaterThanOrEqual(1000);
      expect(["Identity", "System"]).toContain(nav!.group);
    }
  });

  /**
   * A class field is evaluated once, at construction, outside React - so the
   * label a page declares here can never follow a language switch on its own.
   * The `labelKey` beside it is what the sidebar, breadcrumbs and palette
   * resolve at render time, and a page added without one is silently
   * English-only in every application.
   */
  it("names a catalogue key for every label and every group heading", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    alepha.inject(AdminRouter);
    await alepha.start();

    const navs = alepha
      .primitives($page)
      .map((page) => page.options.nav as NavMeta | undefined)
      .filter((nav): nav is NavMeta => nav !== undefined);

    expect(navs.length).toBeGreaterThan(0);
    for (const nav of navs) {
      expect(nav.labelKey).toMatch(/^admin\.nav\./);
      if (nav.group) {
        expect(nav.groupKey).toMatch(/^admin\.nav\.group\./);
      }
    }
  });

  it("leads with an ungrouped dashboard", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    const router = alepha.inject(AdminRouter);
    await alepha.start();

    // The shell root itself, not a child URL: a bare `/admin` resolves to
    // the dashboard rather than redirecting to a second one, and the reason
    // the `indexPath` option no longer exists.
    expect(router.dashboard.options.path).toBe("/");
    expect(router.dashboard.options.parent).toBe(router.layout);
    // Nothing may reintroduce an index redirect behind its back.
    expect(router.layout.options.loader).toBeUndefined();

    const nav = router.dashboard.options.nav;
    // No group puts it in `useNavEntries`' `""` bucket, whose groupOrder is
    // its smallest member: 0, ahead of every real group.
    expect(nav?.group).toBeUndefined();
    expect(nav?.order).toBe(0);

    // The one page deliberately exempt from the action gate asserted above.
    // It has no backing action of its own: reaching it already means holding
    // the layout's `admin:ui`, and it renders only cards that pass their own
    // `can`, so an administrator with nothing to read gets an empty state
    // rather than a locked door. Listed here so the exemption reads as a
    // decision rather than an omission.
    expect(router.dashboard.options.can).toBeUndefined();
  });

  /**
   * The owner's brief: the Jobs tab reads "Admin - Jobs", and so does every
   * admin page, so it cannot be mistaken for an application page of the same
   * name.
   */
  it("titles every admin page 'Admin - <Page>'", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    const admin = alepha.inject(AdminRouter);
    await alepha.start();

    // A function since #Q2392, resolved the way `HeadProvider` does.
    const titleOf = (page: PagePrimitive) => {
      const head = page.options.head as
        | { title?: string }
        | ((...args: any[]) => { title?: string })
        | undefined;
      return (typeof head === "function" ? head({}) : head)?.title;
    };

    const adminPages = alepha
      .primitives($page)
      .filter((page) => page.options.parent === admin.layout);
    expect(adminPages).toHaveLength(16);
    for (const page of adminPages) {
      expect(titleOf(page)).toMatch(/^Admin - \S/);
    }
    expect(titleOf(admin.jobs)).toBe("Admin - Jobs");
    expect(titleOf(admin.jobDetail)).toBe("Admin - Job");
  });

  it("prefixes a $pageAdmin title and keeps its label unprefixed", async () => {
    class AppAdmin {
      product = $pageAdmin({
        path: "/products/:productId",
        head: { title: "Product" },
        component: () => "product",
      });

      labelled = $pageAdmin({
        path: "/orders",
        head: { title: "Orders" },
        nav: { label: "Orders", order: 100 },
        component: () => "orders",
      });

      dynamic = $pageAdmin({
        path: "/reports/:reportId",
        head: (props: { name?: string }) => ({
          title: `Report ${props.name ?? ""}`.trim(),
        }),
        component: () => "report",
      });
    }

    const alepha = Alepha.create().with(AlephaReactRouter);
    const app = alepha.inject(AppAdmin);
    await alepha.start();

    // A static head comes back as a function, so its prefix is read in the
    // language of the request that renders it.
    const resolve = (page: PagePrimitive) =>
      (page.options.head as () => { title?: string })();

    // No nav label and no label: the unprefixed title becomes the label the
    // sidebar and the breadcrumb fall back to.
    expect(resolve(app.product)).toEqual({ title: "Admin - Product" });
    expect(app.product.options.label).toBe("Product");

    // A nav label already names it: nothing is invented.
    expect(resolve(app.labelled)).toEqual({ title: "Admin - Orders" });
    expect(app.labelled.options.label).toBeUndefined();

    // A function head is wrapped, and has no static title to label with.
    const head = app.dynamic.options.head as (props: { name?: string }) => {
      title?: string;
    };
    expect(head({ name: "Q3" }).title).toBe("Admin - Report Q3");
    expect(app.dynamic.options.label).toBeUndefined();
  });

  /**
   * #Q2392: the tab was English on a French back office. Both halves follow
   * the language now: the page's title through its nav key, the prefix
   * through `admin.title`, for a built-in page and for an application's.
   */
  it("titles the tab in the reader's language", async () => {
    class Catalogues {
      en = $dictionary({ lazy: async () => ({ default: {} }) });
      fr = $dictionary({ lazy: async () => ({ default: uiFr }) });
    }
    class AppAdmin {
      product = $pageAdmin({
        path: "/products/:productId",
        head: { title: "Produit" },
        component: () => "product",
      });
    }

    const alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const admin = alepha.inject(AdminRouter);
    const app = alepha.inject(AppAdmin);
    alepha.inject(Catalogues);
    await alepha.start();
    const title = (page: PagePrimitive) =>
      (page.options.head as () => { title?: string })().title;

    const i18n = alepha.inject(I18nProvider);
    await i18n.setLang("en");
    expect(title(admin.users)).toBe("Admin - Users");
    expect(title(admin.keys)).toBe("Admin - API keys");

    await i18n.setLang("fr");
    expect(title(admin.users)).toBe("Administration - Utilisateurs");
    expect(title(admin.jobDetail)).toBe("Administration - Tâche");
    // The application's own title is used as written.
    expect(title(app.product)).toBe("Administration - Produit");
  });
});
