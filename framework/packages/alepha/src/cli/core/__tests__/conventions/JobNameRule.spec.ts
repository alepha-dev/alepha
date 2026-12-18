import { describe, expect, it } from "vitest";

import {
  type ConventionFile,
  type ConventionRuleFinding,
} from "../../conventions/ConventionRule.ts";
import { JobNameRule } from "../../conventions/JobNameRule.ts";
import { ConventionRunner } from "../../services/ConventionRunner.ts";
import { checkFiles, lines } from "../fixtures/conventionHarness.ts";

const RULE = "job-name";

const job = (name: string, extra = "") =>
  `export class Jobs {\n  sweep = $job({\n    name: "${name}",${extra}\n    handler: async () => {},\n  });\n}\n`;

class FrameworkJobNameRule extends JobNameRule {
  protected override isFrameworkPath(relativePath: string): boolean {
    return relativePath.startsWith("packages/");
  }

  protected override checkJob(
    file: ConventionFile,
    call: any,
    config: any,
    name: string,
    isFramework: boolean,
  ): ConventionRuleFinding[] {
    if (
      isFramework &&
      name.startsWith("system.") &&
      !this.findProperty(config, "timeout")
    ) {
      return [
        this.at(
          file,
          call,
          `'${name}' ships from packages/ and declares no timeout.`,
        ),
      ];
    }
    return [];
  }
}

describe("job-name", () => {
  it("accepts <domain>.<action> in lowercase kebab-case everywhere by default", async () => {
    const report = await checkFiles(
      {
        "src/api/jobs/QuestJobs.ts": job("quest.reminders"),
        "packages/@lore/plan/src/api/jobs/EpicJobs.ts": job("epic.sweep-stale"),
      },
      RULE,
    );
    expect(report.findings).toEqual([]);
  });

  it("refuses system.* in application code by default, including under packages/", async () => {
    const report = await checkFiles(
      {
        "apps/lore/src/api/jobs/QuestJobs.ts": job("system.quest.reminders"),
        "packages/@lore/ship/src/api/jobs/ProjectErrorJobs.ts":
          job("system.error.purge"),
      },
      RULE,
    );
    expect(report.findings).toHaveLength(2);
    expect(report.findings[0].message).toContain(
      "system. is reserved for framework packages",
    );
  });

  it("refuses missing, non-literal, and malformed job names", async () => {
    const report = await checkFiles(
      {
        "src/api/jobs/BadJobs.ts": [
          "const dynamic = 'a.b';",
          "export class BadJobs {",
          "  a = $job({ handler: async () => {} });",
          "  b = $job({ name: dynamic, handler: async () => {} });",
          '  c = $job({ name: "Quest:Reminders", handler: async () => {} });',
          '  d = $job({ name: "single", handler: async () => {} });',
          "}",
          "",
        ].join("\n"),
      },
      RULE,
    );
    expect(lines(report)).toEqual([
      [3, RULE],
      [4, RULE],
      [5, RULE],
      [6, RULE],
    ]);
  });

  it("ignores comments, strings, non-object calls and tests", async () => {
    const report = await checkFiles(
      {
        "src/api/jobs/Doc.ts": [
          "// work = $job({ handler: async () => {} })",
          'export const doc = "$job({ cron })";',
          "export const wrap = (opts: any) => $job(opts);",
          "",
        ].join("\n"),
        "src/api/jobs/Job.spec.ts": job("Bad:Name"),
      },
      RULE,
    );
    expect(report.findings).toEqual([]);
  });

  it("supports a framework subclass enforcing system.* and timeout on packages/", async () => {
    const report = await checkFiles(
      {
        "packages/alepha/src/api/jobs/Unprefixed.ts": job("jobs.sweep"),
        "packages/alepha/src/api/jobs/Untimed.ts": job("system.jobs.sweep"),
        "packages/alepha/src/api/jobs/Valid.ts": job(
          "system.jobs.sweep",
          "\n    timeout: [30, 'seconds'],",
        ),
        "apps/shop/src/api/jobs/AppJob.ts": job("orders.expire"),
      },
      RULE,
      (alepha) =>
        alepha.with({ provide: JobNameRule, use: FrameworkJobNameRule }),
    );
    expect(
      report.findings.map((finding) => [finding.file, finding.message]),
    ).toEqual([
      [
        "packages/alepha/src/api/jobs/Unprefixed.ts",
        "'jobs.sweep' ships from a framework package and must be system.<domain>.<action>.",
      ],
      [
        "packages/alepha/src/api/jobs/Untimed.ts",
        "'system.jobs.sweep' ships from packages/ and declares no timeout.",
      ],
    ]);
  });

  it("honours an exemption with a reason, and reports one without", async () => {
    const report = await checkFiles(
      {
        "src/api/jobs/Exempt.ts": [
          "export class Exempt {",
          "  a = $job({",
          "    // alepha-allow job-name: legacy name kept for history",
          '    name: "LegacyJob",',
          "    handler: async () => {},",
          "  });",
          "  b = $job({",
          "    // alepha-allow job-name",
          '    name: "OtherLegacy",',
          "    handler: async () => {},",
          "  });",
          "}",
          "",
        ].join("\n"),
      },
      RULE,
    );
    expect(lines(report)).toEqual([
      [8, ConventionRunner.ENGINE_IDS.noReason],
      [9, RULE],
    ]);
  });
});
