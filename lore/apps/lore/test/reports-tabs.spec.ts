import { projectFixture } from "@lore/core/testing";
import {
  BuildReportShell,
  QualityShell,
  ReportsTabRegistry,
} from "@lore/core/web";
import { WorkShell } from "@lore/plan/web";
import { PromptsShell } from "@lore/prompts/web";
import { DeployShell } from "@lore/ship/web";
import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

/**
 * The tabs as Plan, Ship and core's Quality register them (#E75, #Q2611,
 * #Q4217).
 */
const registry = (() => {
  const alepha = Alepha.create();
  alepha.inject(WorkShell);
  alepha.inject(QualityShell);
  alepha.inject(BuildReportShell);
  alepha.inject(DeployShell);
  alepha.inject(PromptsShell);
  const tabs = alepha.inject(ReportsTabRegistry);
  // Core's own tab, which `CoreRouter` registers.
  tabs.register({
    route: "reportsOverview",
    labelKey: "project.reports.nav.overview",
    order: 5,
  });
  return tabs;
})();

/**
 * Which Reports tabs a project has.
 *
 * Reports itself is Core: its ENTRY is unconditional, and each tab declares
 * what it needs. That split is the point, and it is what the first reading of
 * this epic got wrong - giving Reports to Work would have taken a Ship-only
 * project's Quality tab away with it.
 *
 * Quality was Ship's, then Build's (#E162), and is Reports' own `quality`
 * option since Build went (#Q4217): it shows the push command until CI sends
 * a run (#Q3070), and a project with the option off shows no Quality tab.
 */
describe("reportsTabs", () => {
  it("declares the filters of each tab, and honours none on an unknown tab", () => {
    expect(registry.honours("reportsFlow")).toContain("area");
    expect(registry.honours("reportsFlow")).not.toContain("branch");
    expect(registry.honours("reportsQuality")).toContain("branch");
    expect(registry.honours("reportsBuild")).toEqual([
      "period",
      "compare",
      "branch",
      "app",
    ]);
    expect(registry.honours("reportsDelivery")).not.toContain("branch");
    expect(registry.honours("nowhere")).toEqual([]);
  });

  const names = (
    capabilities: Array<"plan" | "prompts" | "ship" | "reports">,
    quality = false,
    build = false,
  ) =>
    registry
      .tabs(
        projectFixture({
          capabilities,
          options: { reports: { quality, build } },
        }),
      )
      .map((tab) => tab.route);

  it("gives a Plan project its tabs", () => {
    // The fixture turns every option on, `feedback` included.
    expect(names(["plan"])).toEqual([
      "reportsOverview",
      "reportsFlow",
      "reportsReleases",
      "reportsFeedback",
    ]);
  });

  it("hides the Feedback tab while Plan's feedback option is off", () => {
    const tabs = registry
      .tabs(
        projectFixture({
          capabilities: ["plan"],
          options: { plan: { feedback: false } },
        }),
      )
      .map((tab) => tab.route);
    expect(tabs).toContain("reportsReleases");
    expect(tabs).not.toContain("reportsFeedback");
  });

  it("shows Agents while Prompts is on, to who may read the jobs", () => {
    expect(names(["prompts"])).toEqual(["reportsOverview", "reportsAgents"]);
    expect(names(["plan"])).not.toContain("reportsAgents");
    const seen = (permissions: string[]) =>
      registry
        .tabs({
          ...projectFixture({ capabilities: ["prompts", "ship"] }),
          permissions,
        })
        .map((tab) => tab.route);
    expect(seen(["stats:read"])).toEqual(["reportsOverview"]);
    expect(seen(["stats:read", "error:read"])).toEqual([
      "reportsOverview",
      "reportsDelivery",
    ]);
  });

  it("keeps Delivery for a Ship-only project, and no Quality while its option is off", () => {
    // The case that decided Reports is Core rather than Work: this project
    // has no quests at all and still needs to reach its deploys. Quality is
    // an option: not even its empty state shows here.
    expect(names(["ship"])).toEqual(["reportsOverview", "reportsDelivery"]);
  });

  it("gives a project with Quality on its Quality tab, with no pillar at all (#Q4217)", () => {
    // What CI pushed is reached with no quest and no app.
    expect(names(["reports"], true)).toEqual([
      "reportsOverview",
      "reportsQuality",
    ]);
  });

  it("gives the Build tab with Quality and the Build capability off (#Q6818)", () => {
    expect(names(["reports"], false, true)).toEqual([
      "reportsOverview",
      "reportsBuild",
    ]);
    expect(names(["reports"], true, false)).not.toContain("reportsBuild");
  });

  it("hides the Quality tab while Reports' quality option is off", () => {
    expect(names(["reports"], false)).not.toContain("reportsQuality");
  });

  it("hides Delivery and Quality when Ship and Quality are off", () => {
    expect(names(["plan"])).not.toContain("reportsDelivery");
    expect(names(["plan"])).not.toContain("reportsQuality");
  });
});
