import { describe, expect, it } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { BayDoctor, doctorLine } from "../src/core/BayDoctor.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import {
  DOCTOR_NETWORK_TTL_MILLIS,
  DOCTOR_TTL_MILLIS,
  DoctorInventory,
} from "../src/core/DoctorInventory.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { AlephaBay } from "../src/index.ts";
import { ToolProbes } from "../src/runners/ToolProbes.ts";

/**
 * The doctor's warnings in the inventory (#Q5280): what `bay doctor` prints
 * at warn or fail, word for word, cached rather than run on every frame.
 */
const setup = async (runners: Record<string, unknown>) => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "bay-doctor-")));
  const paths: BayPathSet = {
    mode: "user",
    config: join(dir, "config.json"),
    state: join(dir, "state.json"),
    socket: join(dir, "control.sock"),
    pidFile: join(dir, "bay.pid"),
    dataDir: join(dir, "data"),
  };
  await writeFile(
    paths.config,
    JSON.stringify({ metrics: { enabled: false }, runners }),
  );
  const alepha = Alepha.create().with(AlephaBay);
  await alepha.start();
  await alepha.inject(ConfigStore).load(paths.config);
  // The daemon's own paths, as `run` sets them before any part starts.
  (alepha.inject(BayDaemon) as unknown as { paths: BayPathSet }).paths = paths;
  const probes = alepha.inject(ToolProbes) as unknown as {
    claudeCredentials: () => Promise<string | undefined>;
    fetcher: () => Promise<Response>;
  };
  probes.claudeCredentials = async () => undefined;
  probes.fetcher = async () => {
    throw new Error("no network in this spec");
  };
  return {
    dir,
    paths,
    alepha,
    part: alepha.inject(DoctorInventory),
    doctor: alepha.inject(BayDoctor),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
};

describe("DoctorInventory", () => {
  it("reports a runners host with no agent CLI as its failing check, the doctor's line verbatim", async () => {
    const ctx = await setup({ enabled: true, path: "/nonexistent" });
    // This host's own CLIs stay out of it: the probe finds no agent at all.
    (
      ctx.alepha.inject(ToolProbes) as unknown as {
        readTools: () => Promise<unknown[]>;
      }
    ).readTools = async () => [
      { name: "claude", kind: "agent", found: false },
      { name: "git", kind: "tool", found: true },
    ];
    try {
      const { checks } = await ctx.part.part();
      const tools = checks.find((it) => it.check === "runners.tools");
      expect(tools).toEqual({
        check: "runners.tools",
        module: "runners",
        level: "fail",
        line: expect.stringMatching(
          /^FAIL {2}runners\.tools: no agent CLI is installed for /,
        ),
      });
      // Exactly what `bay doctor` prints for the same check.
      const report = await ctx.doctor.run({ paths: ctx.paths });
      const printed = report.checks.find((it) => it.name === "runners.tools");
      expect(tools!.line).toBe(doctorLine(printed!));
      // Only warnings and failures travel; ok and skip stay home.
      expect(checks.every((it) => it.level !== ("ok" as never))).toBe(true);
      // The daemon's config is the one it runs on, never reloaded away.
      expect(ctx.alepha.inject(ConfigStore).current.runners.path).toBe(
        "/nonexistent",
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("caches each check, and keeps a network check's result longer", async () => {
    const ctx = await setup({ enabled: false });
    try {
      let local = 0;
      let remote = 0;
      ctx.doctor.register({
        name: "spec.local",
        docs: "operating#checking-the-host",
        run: () => {
          local++;
          return { status: "warn", detail: `local ${local}` };
        },
      });
      ctx.doctor.register({
        name: "spec.remote",
        module: "apps",
        network: true,
        docs: "backups#where-backups-go",
        run: () => {
          remote++;
          return { status: "fail", detail: `remote ${remote}` };
        },
      });
      const dateTime = ctx.alepha.inject(DateTimeProvider);
      dateTime.pause();

      const first = await ctx.part.part();
      expect(first.checks).toEqual(
        expect.arrayContaining([
          {
            check: "spec.local",
            module: "spec",
            level: "warn",
            line: "warn  spec.local: local 1; see: bay docs operating#checking-the-host",
          },
          {
            check: "spec.remote",
            module: "apps",
            level: "fail",
            line: "FAIL  spec.remote: remote 1; see: bay docs backups#where-backups-go",
          },
        ]),
      );

      // A second frame at once runs nothing again.
      await ctx.part.part();
      expect([local, remote]).toEqual([1, 1]);

      // Past the local TTL, only the local check runs again.
      await dateTime.travel(DOCTOR_TTL_MILLIS + 1, "ms");
      await ctx.part.part();
      expect([local, remote]).toEqual([2, 1]);

      // Past the network TTL, the network check too.
      await dateTime.travel(DOCTOR_NETWORK_TTL_MILLIS, "ms");
      await ctx.part.part();
      expect([local, remote]).toEqual([3, 2]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("names a check's module from its own, its prefix, or core", async () => {
    const ctx = await setup({ enabled: false });
    try {
      const modules = Object.fromEntries(
        ctx.doctor
          .list()
          .map((check) => [
            check.name,
            check.module ??
              (check.name.includes(".") ? check.name.split(".")[0] : "core"),
          ]),
      );
      expect(modules).toEqual(
        expect.objectContaining({
          bun: "core",
          service: "core",
          "metrics.lore": "metrics",
          "runners.tools": "runners",
          "apps.docker": "apps",
          "apps.backup": "apps",
          "apps.ingress": "ingress",
          "upgrade.registry": "upgrade",
        }),
      );
    } finally {
      await ctx.cleanup();
    }
  });
});
