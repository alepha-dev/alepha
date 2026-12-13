import { describe, it } from "vitest";

import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import {
  APP_TABS,
  type AppTab,
  type AppTabOption,
  type AppTabRoute,
  appTabsFor,
  appTabsFrom,
  type GatedAppTab,
  sigilConfigurable,
} from "./appTabs.ts";

const aMachine = () => ({
  machineId: "00000000-0000-4000-8000-0000000000e1",
  machine: {
    id: "00000000-0000-4000-8000-0000000000e1",
    slug: "ovh",
    label: "OVH",
  },
});

const anAccount = () => ({
  accountId: "00000000-0000-4000-8000-0000000000c1",
  account: {
    id: "00000000-0000-4000-8000-0000000000c1",
    name: "acme-cf",
    provider: "cloudflare" as const,
  },
});

const anInstance = (
  kinds?: string[],
  over: Partial<AppInstanceResource> = {},
): AppInstanceResource =>
  ({
    id: "00000000-0000-4000-8000-000000000010",
    projectId: 1,
    app: "acme",
    env: "production",
    createdAt: "2026-08-01T10:00:00.000Z",
    updatedAt: "2026-08-01T10:00:00.000Z",
    ...(kinds
      ? {
          sigilId: "00000000-0000-4000-8000-000000000001",
          sigil: {
            id: "00000000-0000-4000-8000-000000000001",
            tokenPrefix: "sg_test_",
            kinds,
            createdAt: "2026-08-01T10:00:00.000Z",
          },
        }
      : {}),
    ...over,
  }) as AppInstanceResource;

const routes = (instance: AppInstanceResource) =>
  appTabsFor(instance).map((tab) => tab.route);

describe("the instance's tab set", () => {
  it("gives an instance with nothing two tabs", ({ expect }) => {
    // The normal state right after creation.
    expect(routes(anInstance())).toEqual(["app", "appSettings"]);
  });

  it("unlocks four more with a sigil that collects everything", ({
    expect,
  }) => {
    expect(routes(anInstance(["beacon", "errors"]))).toEqual([
      "app",
      "appAnalytics",
      "appVitals",
      "appErrors",
      "appExplore",
      "appSettings",
    ]);
  });

  it("keeps the per-kind gates inside the sigil's four", ({ expect }) => {
    // `beacon` fills the view and vitals datasets; `projectErrors` fills the error
    // groups. An instance can carry either without the other, and copying one
    // gate from the other tab would get both backwards.
    expect(routes(anInstance(["beacon"]))).not.toContain("appErrors");
    expect(routes(anInstance(["errors"]))).toContain("appErrors");
    expect(routes(anInstance(["errors"]))).not.toContain("appAnalytics");
  });

  it("unlocks nothing for a sigil with every kind switched off", ({
    expect,
  }) => {
    // The honest answer: the credential exists and is allowed to collect
    // nothing, so there is nothing behind any of the four.
    expect(routes(anInstance([]))).toEqual(["app", "appSettings"]);
  });

  it("adds Deploy and Environment for a target, and only for a target", ({
    expect,
  }) => {
    // Both unlock on the same predicate and for the same reason: a target is
    // where a deploy goes and where its variables end up, so a copy with
    // nowhere to deploy has neither a history nor anything to configure.
    // Choosing one on the Settings tab is what makes the pair appear.
    expect(routes(anInstance(undefined, aMachine()))).toEqual([
      "app",
      "appDeploy",
      "appEnvironment",
      "appBackups",
      "appSettings",
    ]);
    expect(routes(anInstance())).not.toContain("appDeploy");
    expect(routes(anInstance())).not.toContain("appEnvironment");
  });

  it("adds Backups for a machine, never for a stack environment", ({
    expect,
  }) => {
    // Backups are Bay's: a copy deployed through a stack has Deploy and
    // Environment, and no Bay instance to back up.
    const stacked = routes(
      anInstance(undefined, { stackEnvironmentId: crypto.randomUUID() }),
    );
    expect(stacked).toContain("appDeploy");
    expect(stacked).not.toContain("appBackups");
  });

  it("adds Backups for a machine only", ({ expect }) => {
    // Backups are Bay's: a Cloudflare account has nothing to back up.
    expect(routes(anInstance(undefined, aMachine()))).toContain("appBackups");
    const cloudflare = routes(anInstance(undefined, anAccount()));
    expect(cloudflare).toContain("appDeploy");
    expect(cloudflare).not.toContain("appBackups");
  });

  it("configures Sigil only for a copy with a sigil that Lore deploys (#Q3103)", ({
    expect,
  }) => {
    // A sigil alone is a copy Lore only hears from: what it sends is decided
    // in its own deploy, so there is nothing here to switch.
    expect(sigilConfigurable(anInstance(["beacon"]))).toBe(false);
    // Somewhere to deploy with no sigil collects nothing.
    expect(sigilConfigurable(anInstance(undefined, aMachine()))).toBe(false);
    expect(sigilConfigurable(anInstance(["beacon"], aMachine()))).toBe(true);
    expect(sigilConfigurable(anInstance(["beacon"], anAccount()))).toBe(true);
    expect(
      sigilConfigurable(
        anInstance(["beacon"], { stackEnvironmentId: crypto.randomUUID() }),
      ),
    ).toBe(true);
    // A Settings section, not a tab.
    expect(APP_TABS.map((tab) => tab.route)).not.toContain("appSigil");
  });

  it("keeps Settings last in every combination", ({ expect }) => {
    // What makes the bar stable as an instance gains capabilities: tabs appear
    // and disappear BETWEEN Overview and Settings rather than at the edge.
    for (const kinds of [
      undefined,
      [],
      ["beacon"],
      ["errors"],
      ["beacon", "errors"],
    ]) {
      const set = routes(anInstance(kinds));
      expect(set.at(0)).toBe("app");
      expect(set.at(-1)).toBe("appSettings");
    }
  });

  it("takes the telemetry four away when the project's track option is off", ({
    expect,
  }) => {
    const instance = anInstance(["beacon", "errors"]);
    expect(
      appTabsFor(instance, { track: false }).map((tab) => tab.route),
    ).toEqual(["app", "appSettings"]);
    // And gives them all back untouched when it returns: the project switch
    // narrows, it never rewrites what each instance unlocked.
    expect(
      appTabsFor(instance, { track: true }).map((tab) => tab.route),
    ).toEqual(appTabsFor(instance).map((tab) => tab.route));
  });

  it("reads a missing key as off rather than as absent", ({ expect }) => {
    // Narrow, never widen - the rule `projectCapabilities` states for the
    // server's own reads. An empty bag is a project with nothing switched on,
    // not a caller declining to filter.
    expect(
      appTabsFor(anInstance(["beacon", "errors"]), {}).map((tab) => tab.route),
    ).toEqual(["app", "appSettings"]);
  });

  it("gives every gated tab an option and every baseline tab none", ({
    expect,
  }) => {
    // Overview and Settings are the Ship baseline per
    // `shipCapabilityOptionsSchema`, so they answer to no switch at all.
    const baseline = new Set(["app", "appSettings"]);
    for (const tab of APP_TABS) {
      if (baseline.has(tab.route)) {
        expect(tab.unlockedBy).toBeUndefined();
        expect(tab.option).toBeUndefined();
      } else {
        // ⚠️ Each names its own, and this used to assert `track` for all of
        // them - which is exactly the coincidence that would have hidden the
        // Environment tab from a project deploying through Lore with telemetry
        // off. The set is what is asserted now, not one value.
        expect(tab.unlockedBy).toBeTypeOf("function");
        expect(["track", "deploy", "uptime"]).toContain(tab.option);
      }
    }
  });

  it("shows Uptime while the copy's monitor is on, and only with the uptime option", ({
    expect,
  }) => {
    const routes = (
      monitor: { id: string; active: boolean } | undefined,
      uptime: boolean,
    ) =>
      appTabsFor(
        {
          id: "00000000-0000-4000-8000-000000000001",
          projectId: 1,
          app: "web",
          env: "production",
          ephemeral: false,
          createdAt: "2026-11-15T00:00:00.000Z",
          updatedAt: "2026-11-15T00:00:00.000Z",
          ...(monitor ? { monitor } : {}),
        } as Parameters<typeof appTabsFor>[0],
        { uptime },
      ).map((tab) => tab.route);
    const on = { id: "00000000-0000-4000-8000-000000000002", active: true };
    expect(routes(on, true)).toEqual(["app", "appUptime", "appSettings"]);
    expect(routes({ ...on, active: false }, true)).not.toContain("appUptime");
    expect(routes(undefined, true)).not.toContain("appUptime");
    expect(routes(on, false)).not.toContain("appUptime");
  });

  it("gates Deploy and Environment on deploy, never on track", ({ expect }) => {
    // ⚠️ The pair that matters. One is the screen holding a project's
    // production credentials and the other is how anything ships at all;
    // either vanishing because somebody turned TELEMETRY off is a support
    // ticket nobody diagnoses, and it is exactly what the implicit
    // `ship.track` on every gated tab used to do.
    for (const route of ["appDeploy", "appEnvironment", "appBackups"]) {
      expect(APP_TABS.find((it) => it.route === route)?.option).toBe("deploy");
    }

    const onMachine = anInstance(undefined, aMachine());
    const routesOf = (options: { track: boolean; deploy: boolean }) =>
      appTabsFor(onMachine, options).map((it) => it.route);

    expect(routesOf({ track: false, deploy: true })).toEqual([
      "app",
      "appDeploy",
      "appEnvironment",
      "appBackups",
      "appSettings",
    ]);
    expect(routesOf({ track: true, deploy: false })).toEqual([
      "app",
      "appSettings",
    ]);
  });

  it("carries no count on Errors and no Changelog slot", ({ expect }) => {
    expect(APP_TABS.map((tab) => tab.route)).not.toContain("appChangelog");
    // A `count` would need a query per page load to fill, and a confident `0`
    // where it had not resolved.
    expect(APP_TABS.every((tab) => !("count" in tab))).toBe(true);
  });
});

describe("the two axes of a tab's gate", () => {
  /**
   * A tab set with one tab per option, which `APP_TABS` cannot be until epic
   * #1's Deploy tab and #1813's Environment tab exist. Nothing here depends on
   * which route a tab is, only on which option it names.
   */
  const gatedOn = (option: AppTabOption, route: AppTabRoute): GatedAppTab => ({
    route,
    labelKey: "app.tab.overview",
    unlockedBy: () => true,
    option,
  });

  const twoAxes: AppTab[] = [
    { route: "app", labelKey: "app.tab.overview" },
    gatedOn("track", "appAnalytics"),
    gatedOn("deploy", "appDeploy"),
    { route: "appSettings", labelKey: "app.tab.settings" },
  ];

  const routesOf = (options: Partial<Record<AppTabOption, boolean>>) =>
    appTabsFrom(twoAxes, anInstance(), options).map((tab) => tab.route);

  it("keeps the deploy tab for a project that tracks nothing", ({ expect }) => {
    // The project this epic is for: deploys through Lore, wants no analytics
    // sigil. Before the option was per tab it lost the Deploy tab with nothing
    // on screen saying why, and the switch that would bring it back was
    // labelled for telemetry.
    expect(routesOf({ track: false, deploy: true })).toEqual([
      "app",
      "appDeploy",
      "appSettings",
    ]);
  });

  it("keeps the telemetry tab for a project that deploys elsewhere", ({
    expect,
  }) => {
    expect(routesOf({ track: true, deploy: false })).toEqual([
      "app",
      "appAnalytics",
      "appSettings",
    ]);
  });

  it("leaves the baseline standing with every option off", ({ expect }) => {
    expect(routesOf({ track: false, deploy: false })).toEqual([
      "app",
      "appSettings",
    ]);
  });

  it("keeps Settings last whichever options are on", ({ expect }) => {
    for (const options of [
      { track: false, deploy: false },
      { track: true, deploy: false },
      { track: false, deploy: true },
      { track: true, deploy: true },
    ]) {
      expect(routesOf(options).at(-1)).toBe("appSettings");
    }
  });
});
