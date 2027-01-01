import { Alepha } from "alepha";
import { VerifyReporter } from "alepha/cli";
import { CliProvider } from "alepha/command";
import { LinkProvider } from "alepha/server/links";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import { BuildCommand } from "../commands/BuildCommand.ts";
import { BuildReportReader } from "../services/BuildReportReader.ts";

class FakeLinkProvider extends LinkProvider {
  public pushes: any[] = [];

  // Matches the real client's own loose virtual-action shape.
  override client(): any {
    return {
      getProjectBySlug: async (config: any) => ({
        id: 7,
        slug: config.params.slug,
      }),
      pushBuildReport: async (config: any) => {
        this.pushes.push(config);
        return { id: "00000000-0000-4000-8000-000000000001" };
      },
    };
  }
}

describe("lore build push", () => {
  const FILE = "/repo/node_modules/.alepha/verify-report.json";
  const report = {
    version: 1,
    complete: true,
    startedAt: "2027-01-01T03:00:00.000Z",
    durationMs: 60_000,
    steps: [
      { name: "alepha lint", phase: "lint", durationMs: 9_000 },
      { name: "Smoke", durationMs: 1_000 },
    ],
    apps: [{ app: "apps/web", clientJs: 1000, clientChunks: 3 }],
  };

  const push = async (content: unknown, argv = "") => {
    const alepha = Alepha.create({
      env: {
        LORE_API_KEY: "lore_secret",
        LORE_PROJECT: "acme",
        // Real variables where this suite runs.
        GITHUB_SHA: "0b35cb3",
        GITHUB_REF_NAME: "main",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: LinkProvider, use: FakeLinkProvider });
    if (content !== undefined) {
      await alepha
        .inject(MemoryFileSystemProvider)
        .writeFile(
          FILE,
          typeof content === "string" ? content : JSON.stringify(content),
        );
    }
    const { pushes } = alepha.inject(FakeLinkProvider);
    const done = alepha
      .inject(CliProvider)
      .run(alepha.inject(BuildCommand).push, { argv, root: "/repo" });
    return { done, pushes };
  };

  it("reads the file alepha verify writes", () => {
    expect(BuildReportReader.FILE).toBe(VerifyReporter.FILE);
  });

  it("sends the figures, with the commit, the branch and this machine", async () => {
    const { done, pushes } = await push(report);
    await done;

    expect(pushes).toHaveLength(1);
    const { params, body } = pushes[0];
    expect(params).toEqual({ projectId: 7 });
    expect(body).toMatchObject({
      commitSha: "0b35cb3",
      branch: "main",
      durationMs: 60_000,
      steps: report.steps,
      apps: report.apps,
    });
    expect(body.machine).toMatch(/, \d+ cores$/);
    // Facts of the file, not of the measure.
    expect(Object.keys(body)).not.toContain("complete");
  });

  it("files the report under --branch and --machine", async () => {
    const { done, pushes } = await push(
      report,
      "--branch lore/main --machine builder",
    );
    await done;

    expect(pushes[0].body).toMatchObject({
      branch: "lore/main",
      machine: "builder",
    });
  });

  it.each([
    ["no report", undefined, /No build report/],
    ["a run that failed", { ...report, complete: false }, /did not pass/],
    ["a file cut short", '{"version":1,', /not valid JSON/],
    ["another format", { ...report, version: 2 }, /not a report this CLI/],
  ])("refuses %s, and says why", async (_name, content, reason) => {
    const { done, pushes } = await push(content);

    await expect(done).rejects.toThrow(reason);
    expect(pushes).toEqual([]);
  });
});
