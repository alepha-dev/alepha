import { ReportsSummaryRegistry } from "@lore/core/api";
import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { ReportsSummaryMarkdown } from "@lore/core/web";
import { ProjectReportsService } from "@lore/plan/api";
import { createTestQuest, WorkTestEntities } from "@lore/plan/testing";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * The reports service, counting its Flow overviews: what the Summary's work
 * line must no longer read (#Q5342).
 */
class CountingReports extends ProjectReportsService {
  public overviews = 0;

  override async overview(
    ...args: Parameters<ProjectReportsService["overview"]>
  ) {
    this.overviews += 1;
    return super.overview(...args);
  }
}

/**
 * The Summary tab's lines (#Q2999): each module's, gated by its capability.
 */
describe("ReportsSummaryRegistry", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with({ provide: ProjectReportsService, use: CountingReports });
    bootLore(alepha);
    alepha.inject(CoreTestEntities);
    alepha.inject(WorkTestEntities);
    alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("reads only the capabilities a project has", async ({ expect }) => {
    const project = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }],
    });

    const lines = await alepha
      .inject(ReportsSummaryRegistry)
      .lines(project.id, {});

    expect(new Set(lines.map((line) => line.capability))).toEqual(
      new Set(["plan"]),
    );
  });

  it("registers a line for every capability that has one", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha, {
      capabilities: [
        { key: "plan", options: { feedback: true } },
        { key: "remember" },
        { key: "ship" },
      ],
    });

    const lines = await alepha
      .inject(ReportsSummaryRegistry)
      .lines(project.id, {});

    expect(new Set(lines.map((line) => line.capability))).toEqual(
      new Set(["plan", "remember", "ship"]),
    );
  });

  it("puts each line in the group it measures, never named after a capability (#Q5175)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha, {
      capabilities: [
        { key: "plan", options: { feedback: true } },
        { key: "remember" },
        { key: "ship" },
      ],
    });

    const lines = await alepha
      .inject(ReportsSummaryRegistry)
      .lines(project.id, {});
    const groupOf = new Map(lines.map((line) => [line.key, line.group]));

    expect(groupOf.get("throughput")).toBe("work");
    expect(groupOf.get("releasesShipped")).toBe("work");
    expect(groupOf.get("feedbackIn")).toBe("feedback");
    expect(groupOf.get("feedbackTriaged")).toBe("feedback");
    expect(groupOf.get("feedbackPending")).toBe("feedback");
    expect(groupOf.get("foliosCreated")).toBe("knowledge");
    expect(groupOf.get("deploys")).toBe("operations");
  });

  it("gives a period figure a previous one, and a snapshot none", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }],
    });

    const lines = await alepha
      .inject(ReportsSummaryRegistry)
      .lines(project.id, {
        from: new Date(Date.now() - 86_400_000).toISOString(),
      });

    const byKey = new Map(lines.map((line) => [line.key, line]));
    expect(byKey.get("throughput")?.previous).toBe(0);
    expect(byKey.get("wip")?.previous).toBeUndefined();
  });

  // #Q5342: the work line read a whole Flow overview per period (some eleven
  // statements each) to keep three of its numbers.
  it("reads the work line's figures without the Flow overview, and they match it", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }],
    });
    const hours = (n: number) => new Date(Date.now() - n * 3_600_000);
    const at = (n: number) => hours(n).toISOString();
    // Completed this period, last period, in progress, held, and to do.
    await createTestQuest(alepha, project, {
      acceptedAt: at(30),
      completedAt: at(20),
    });
    await createTestQuest(alepha, project, {
      acceptedAt: at(12),
      completedAt: at(2),
    });
    await createTestQuest(alepha, project, {
      acceptedAt: at(60),
      completedAt: at(50),
    });
    await createTestQuest(alepha, project, { acceptedAt: at(5) });
    await createTestQuest(alepha, project, {
      acceptedAt: at(5),
      heldAt: at(1),
    });
    await createTestQuest(alepha, project, {});
    const query = { from: at(48) };
    const previous = {
      from: at(96),
      to: new Date(hours(48).valueOf() - 1).toISOString(),
    };

    const reports = alepha.inject(ProjectReportsService) as CountingReports;
    const [now, before] = [
      await reports.overview(project.id, { ...query, compare: false }),
      await reports.overview(project.id, { ...previous, compare: false }),
    ];
    reports.overviews = 0;
    const violations = alepha.inject(RuntimeViolationRecorder);
    violations.clear();

    const lines = await alepha
      .inject(RuntimeRulesProvider)
      .runUnit(
        { kind: "request", route: "/api/projects/:projectId/reports" },
        () => alepha.inject(ReportsSummaryRegistry).lines(project.id, query),
      );
    violations.expectNone();
    const byKey = new Map(lines.map((line) => [line.key, line]));

    expect(reports.overviews).toBe(0);
    expect(byKey.get("throughput")?.value).toBe(2);
    expect(byKey.get("throughput")?.value).toBe(now.period.completed);
    expect(byKey.get("throughput")?.previous).toBe(before.period.completed);
    expect(byKey.get("cycleTime")?.value).toBe(now.period.medianCycleTimeHours);
    expect(byKey.get("cycleTime")?.previous).toBe(
      before.period.medianCycleTimeHours,
    );
    expect(byKey.get("wip")?.value).toBe(1);
    expect(byKey.get("wip")?.value).toBe(now.kpis.openQuests);
  });
});

describe("ReportsSummaryMarkdown", () => {
  it("renders the lines under their group's title, in the tab's order, with the previous figure (#Q5175)", ({
    expect,
  }) => {
    const text = new ReportsSummaryMarkdown().render(
      "Lore",
      [
        {
          key: "foliosCreated",
          capability: "remember",
          group: "knowledge",
          value: 2,
          format: "count",
        },
        {
          key: "throughput",
          capability: "plan",
          group: "work",
          value: 4,
          previous: 2,
          format: "count",
        },
        {
          key: "wip",
          capability: "plan",
          group: "work",
          value: 3,
          format: "count",
        },
      ],
      {
        group: (group) => group.toUpperCase(),
        line: (key) => key.toUpperCase(),
        format: (_line, value) => String(value),
      },
    );

    expect(text).toBe(
      [
        "## Lore",
        "",
        "### WORK",
        "",
        "- THROUGHPUT: 4 (was 2)",
        "- WIP: 3",
        "",
        "### KNOWLEDGE",
        "",
        "- FOLIOSCREATED: 2",
      ].join("\n"),
    );
  });
});
