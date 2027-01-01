import { BuildI18n, BuildShell } from "@lore/build/web";
import { ChatI18n } from "@lore/chat/web";
import { ChatShell } from "@lore/chat/web";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  pageCrumbAtom,
  ProjectShellRegistry,
  ProjectTrail,
  MachineShell,
  BuildReportShell,
  QualityShell,
  SECTION_HREF_ROUTES,
} from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import {
  currentPersonaAtom,
  RequirementsShell,
} from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { currentAreaAtom, WorkShell } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { PromptsShell } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import { DeployShell } from "@lore/ship/web";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import * as reactRouter from "alepha/react/router";
import { ReactRouter } from "alepha/react/router";
import { afterEach, describe, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";

/**
 * A detail page ends its breadcrumb trail with itself (#Q3408), where three
 * of them used to carry a back link in their body instead: a machine's
 * console ("All machines"), an area's settings page ("Back to areas") and
 * a page's own back link. The trail above them
 * (Project > section) comes from `ProjectView`; these are the leaves the
 * modules contribute, read the way `ProjectView` reads them.
 */
/**
 * Paths without a route table: the trail's labels are what these specs read.
 */
class PathRouter extends ReactRouter<any> {
  public override path(name: string): any {
    return `/${name}`;
  }
}

/**
 * Starting the container in jsdom mounts the app into the document, and
 * stopping it does not unmount that root: React work it scheduled would fire
 * after jsdom is torn down ("window is not defined") and fail the run with
 * every test green. This substitute unmounts on demand.
 *
 * ⚠️ Untyped on purpose: the renderer is exported by the browser entry of
 * `alepha/react/router`, which is the one jsdom loads, while the types are
 * the server entry's, which does not export it.
 */
const Renderer = (reactRouter as any).ReactBrowserRendererProvider;

class UnmountingRenderer extends Renderer {
  public unmount(): void {
    (this as any).root?.unmount();
    (this as any).root = undefined;
  }
}

describe("the leaf crumb of a detail page", () => {
  const containers: Alepha[] = [];

  afterEach(async () => {
    for (const alepha of containers.splice(0)) {
      (alepha.inject(UnmountingRenderer) as UnmountingRenderer).unmount();
      await alepha.stop();
    }
  });

  const setup = async () => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReactI18n)
      .with({ provide: ReactRouter, use: PathRouter })
      .with({ provide: Renderer, use: UnmountingRenderer });
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
    alepha.inject(WorkShell);
    alepha.inject(RequirementsShell);
    alepha.inject(DeployShell);
    alepha.inject(MachineShell);
    alepha.inject(ChatShell);
    // Settings > Pipelines, and the Reports tab of Settings > General.
    alepha.inject(BuildI18n);
    alepha.inject(BuildShell);
    alepha.inject(QualityShell);
    alepha.inject(BuildReportShell);
    // The prompts' settings section, whose Jobs tab is also on a job's
    // page: it must add no crumb of its own there (#Q4582).
    alepha.inject(PromptsShell);
    alepha.inject(ProjectTrail);
    await alepha.start();
    containers.push(alepha);
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );

    const leaves = (routeName: string, params: Record<string, string> = {}) =>
      alepha
        .inject(ProjectShellRegistry)
        .crumbContributions()
        .map((contribution) =>
          contribution.crumb({
            routeName,
            params,
            get: (atom) => alepha.store.get(atom as any) as any,
            projectSlug: "acme",
            path: (route, routeParams) =>
              `${route}:${JSON.stringify(routeParams)}`,
          }),
        )
        .filter((crumb) => crumb !== undefined)
        // A leaf named by an i18n key reads as its key here.
        .map((crumb) =>
          "labelKey" in crumb
            ? { label: crumb.labelKey, href: crumb.href }
            : crumb,
        );

    return { alepha, leaves };
  };

  it("a machine's console ends with the machine, on every tab", async ({
    expect,
  }) => {
    const { leaves } = await setup();

    for (const route of ["machineOverview", "machineApps", "machineSettings"]) {
      const crumbs = leaves(route, { machineSlug: "ovh" });
      expect(crumbs).toHaveLength(1);
      expect(crumbs[0]?.label).toBe("ovh");
      expect(crumbs[0]?.href).toContain("machineOverview");
    }
  });

  it("a persona's page ends with its reference alone, as an epic's (#E153)", async ({
    expect,
  }) => {
    const { alepha, leaves } = await setup();
    alepha.store.set(currentPersonaAtom, {
      id: 4,
      projectId: 7,
      number: 2,
      kind: "human",
      name: "Léa",
      who: "",
      goals: "",
      frustrations: "",
      areas: [],
      createdAt: "2026-11-10T10:00:00.000Z",
      updatedAt: "2026-11-10T10:00:00.000Z",
    });

    const crumbs = leaves("projectPersona", { personaNumber: "2" });
    // No crumb for the tab, and no title: "Acme > Requirements > #A2".
    expect(crumbs.map((it) => it?.label)).toEqual(["#A2"]);
    expect(crumbs[0]?.href).toBeUndefined();
    expect(leaves("projectPersonas")).toEqual([]);
    // "Requirements" climbs back to the tab that lists the page.
    expect(SECTION_HREF_ROUTES.projectPersona).toBe("projectPersonas");
    expect(SECTION_HREF_ROUTES.projectUseCase).toBe("projectUseCases");
  });

  it("the test book names itself (#E153)", async ({ expect }) => {
    const { leaves } = await setup();
    expect(
      leaves("projectRequirementsTestBook").map((it) => it?.label),
    ).toEqual(["requirements.trace.export.testBook"]);
  });

  it("an area's settings page ends with the area's name", async ({
    expect,
  }) => {
    const { alepha, leaves } = await setup();
    alepha.store.set(currentAreaAtom, {
      id: 3,
      projectId: 7,
      name: "alepha/api/users",
      description: "",
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:00:00.000Z",
      questCount: 0,
      openQuestCount: 0,
    });

    expect(leaves("projectSettingsArea", { areaId: "3" })).toEqual([
      { label: "alepha/api/users" },
    ]);
    // Nothing leaks onto the list it belongs to.
    expect(leaves("projectSettingsAreas")).toEqual([]);
  });

  it("an artifact page ends with app/tag, Artifacts linking back", async ({
    expect,
  }) => {
    const { alepha, leaves } = await setup();
    const params = { app: "shop", artifactTag: "latest" };

    expect(leaves("projectArtifact", params)).toEqual([
      { label: "shop/latest" },
    ]);
    // Nothing leaks onto the list it belongs to.
    expect(leaves("projectArtifacts")).toEqual([]);

    const trail = alepha.inject(ProjectTrail);
    expect(trail.crumbs("projectArtifact", params)).toEqual([
      { label: "Acme", href: "/project" },
      { label: "Artifacts", href: "/projectArtifacts" },
      { label: "shop/latest" },
    ]);
    expect(trail.title("projectArtifact", params)).toBe(
      "Acme › Artifacts › shop/latest",
    );
  });

  it("every settings page reads Project › Settings › Section, and a tab other than the first adds its name (#Q5902)", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    const trail = alepha.inject(ProjectTrail);
    const titles = {
      projectSettingsBanner: "General",
      projectSettingsCapabilities: "General › Capabilities",
      projectSettingsQuality: "General › Reports",
      projectSettingsPipelines: "Pipelines",
      projectSettingsPipelineRuns: "Pipelines › Runs",
      projectSettingsPipelineRun: "Pipelines › Runs",
      projectSettingsPipelineOptions: "Pipelines › Options",
      projectSettingsMembers: "Members",
      projectSettingsRanks: "Members › Ranks",
      projectSettingsNotifications: "Notifications",
      projectSettingsNotificationChannels: "Notifications › Channels",
      projectSettingsWork: "Quests",
      projectSettingsBoard: "Quests › Kanban",
      projectSettingsAreas: "Quests › Areas",
      projectSettingsTagColors: "Quests › Tags",
      projectSettingsFeedback: "Quests › Feedback",
      projectSettingsRequirements: "Quests › Requirements",
      projectSettingsPrompts: "Prompts",
      projectSettingsPromptJobs: "Prompts › Jobs",
      projectSettingsMachines: "Machines",
      projectSettingsAccounts: "Accounts",
      projectSettingsBots: "Bots",
    };

    for (const [route, title] of Object.entries(titles)) {
      expect(trail.title(route, {}), route).toBe(`Acme › Settings › ${title}`);
    }
    // No tab of a registered section is left out of the list above.
    const tabs = alepha
      .inject(ProjectShellRegistry)
      .settingsSections()
      .flatMap((section) => section.tabs.map((tab) => tab.route));
    expect(tabs.filter((route) => !(route in titles))).toEqual([]);
  });

  it("a settings crumb links to its page, except on that page (#Q5902)", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    const trail = alepha.inject(ProjectTrail);
    const settings = [
      { label: "Acme", href: "/project" },
      { label: "Settings" },
    ];
    const pipelines = { label: "Pipelines", href: "/projectSettingsPipelines" };

    expect(trail.crumbs("projectSettingsPrompts", {})).toEqual([
      ...settings,
      { label: "Prompts" },
    ]);
    expect(trail.crumbs("projectSettingsPromptJobs", {})).toEqual([
      ...settings,
      { label: "Prompts", href: "/projectSettingsPrompts" },
      { label: "Jobs" },
    ]);
    expect(trail.crumbs("projectSettingsPipelineOptions", {})).toEqual([
      ...settings,
      pipelines,
      { label: "Options" },
    ]);
    // A run's page is under the Runs tab, so both climb back.
    expect(trail.crumbs("projectSettingsPipelineRun", {})).toEqual([
      ...settings,
      pipelines,
      { label: "Runs", href: "/projectSettingsPipelineRuns" },
    ]);
  });

  it("a bot's page links Bots back to the list, and the list does not link itself (#Q5900)", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    const trail = alepha.inject(ProjectTrail);
    const settings = [
      { label: "Acme", href: "/project" },
      { label: "Settings" },
    ];
    alepha.store.set(pageCrumbAtom, {
      routeName: "projectSettingsBot",
      label: "Alfred",
    });

    expect(trail.crumbs("projectSettingsBot", { botId: "b1" })).toEqual([
      ...settings,
      { label: "Bots", href: "/projectSettingsBots" },
      { label: "Alfred" },
    ]);
    expect(trail.crumbs("projectSettingsBots", {})).toEqual([
      ...settings,
      { label: "Bots" },
    ]);
  });

  it("a crumb to a tab the reader's rank does not open is plain text (#Q5902)", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        title: "Acme",
        slug: "acme",
        permissions: ["project:read", "rank:manage"],
      }),
    );

    expect(
      alepha.inject(ProjectTrail).crumbs("projectSettingsRanks", {}),
    ).toEqual([
      { label: "Acme", href: "/project" },
      { label: "Settings" },
      { label: "Members" },
      { label: "Ranks" },
    ]);
  });

  it("a prompt's and a job's page, outside Settings, read Project › Prompts › Jobs › Name (#Q4582)", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    const trail = alepha.inject(ProjectTrail);
    const prompts = { label: "Prompts", href: "/projectSettingsPrompts" };
    const jobs = { label: "Jobs", href: "/projectSettingsPromptJobs" };

    alepha.store.set(pageCrumbAtom, {
      routeName: "projectPrompt",
      label: "Work on loose quests",
    });
    expect(trail.crumbs("projectPrompt", { name: "work" })).toEqual([
      { label: "Acme", href: "/project" },
      prompts,
      { label: "Work on loose quests" },
    ]);

    alepha.store.set(pageCrumbAtom, {
      routeName: "projectJob",
      label: "Triage feedback and errors",
    });
    expect(trail.crumbs("projectJob", { jobId: "j1" })).toEqual([
      { label: "Acme", href: "/project" },
      prompts,
      jobs,
      { label: "Triage feedback and errors" },
    ]);
    // The tab's title follows the same trail (#Q3408).
    expect(trail.title("projectJob", { jobId: "j1" })).toBe(
      "Acme › Prompts › Jobs › Triage feedback and errors",
    );
  });

  it("the title is the trail the breadcrumb draws, joined", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    alepha.store.set(currentAreaAtom, {
      id: 3,
      projectId: 7,
      name: "alepha/api/users",
      description: "",
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:00:00.000Z",
      questCount: 0,
      openQuestCount: 0,
    });
    const trail = alepha.inject(ProjectTrail);

    const crumbs = trail.crumbs("projectSettingsArea", { areaId: "3" });

    expect(crumbs).toEqual([
      { label: "Acme", href: "/project" },
      { label: "Settings" },
      { label: "Quests", href: "/projectSettingsWork" },
      { label: "Areas", href: "/projectSettingsAreas" },
      { label: "alepha/api/users" },
    ]);
    expect(trail.title("projectSettingsArea", { areaId: "3" })).toBe(
      crumbs.map((crumb) => crumb.label).join(" › "),
    );
  });

  it("a leaf a page names for itself lands on that page only", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    const trail = alepha.inject(ProjectTrail);
    alepha.store.set(pageCrumbAtom, {
      routeName: "projectSettingsNotificationChannels",
      label: "Webhook to CI",
    });

    expect(trail.title("projectSettingsNotificationChannels", {})).toMatch(
      / › Webhook to CI$/,
    );
    expect(trail.title("projectSettingsNotifications", {})).not.toContain(
      "Webhook to CI",
    );
  });

  it("renders Project › Settings › Machines for Machines, Accounts for Accounts (#Q5500), Quests for Quests, and Bots for Bots (#Q5612)", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    const trail = alepha.inject(ProjectTrail);

    expect(trail.title("projectSettingsMachines", {})).toBe(
      "Acme › Settings › Machines",
    );
    expect(trail.title("projectSettingsAccounts", {})).toBe(
      "Acme › Settings › Accounts",
    );
    expect(trail.title("projectSettingsWork", {})).toBe(
      "Acme › Settings › Quests",
    );
    expect(trail.title("projectSettingsBots", {})).toBe(
      "Acme › Settings › Bots",
    );
  });

  it("emits inert Chat and Bots section crumbs while keeping the project root linked (#Q5637)", async ({
    expect,
  }) => {
    const { alepha } = await setup();
    const trail = alepha.inject(ProjectTrail);

    alepha.store.set(pageCrumbAtom, {
      routeName: "projectChatRoom",
      label: "general",
    });
    expect(trail.crumbs("projectChatRoom", { room: "general" })).toEqual([
      { label: "Acme", href: "/project" },
      { label: "Chat", href: undefined },
      { label: "general" },
    ]);

    alepha.store.set(pageCrumbAtom, {
      routeName: "projectAgentNew",
      label: "Lore",
    });
    expect(trail.crumbs("projectAgentNew", {})).toEqual([
      { label: "Acme", href: "/project" },
      { label: "Sessions", href: undefined },
      { label: "Lore" },
    ]);

    // A session's leaf is its short id, and the tab's title its name, which
    // it follows on a rename (#Q6710).
    const params = { conversationId: "00000000-0000-4000-8000-000000000001" };
    for (const title of ["Check CI", "Check the nightly CI"]) {
      alepha.store.set(pageCrumbAtom, {
        routeName: "projectAgentConversation",
        label: "00000000",
        title,
      });
      expect(
        trail.crumbs("projectAgentConversation", params).map((it) => it.label),
      ).toEqual(["Acme", "Sessions", "00000000"]);
      expect(trail.title("projectAgentConversation", params)).toBe(
        `Acme › Sessions › ${title}`,
      );
    }
  });
});
