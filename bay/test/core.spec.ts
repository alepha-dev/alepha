import { describe, expect, it } from "bun:test";

import { Alepha } from "alepha";
import {
  BunShellProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";

import { forbiddenInput } from "../scripts/build.ts";
import { Apps } from "../src/apps/Apps.ts";
import { Backups } from "../src/backups/Backups.ts";
import { AlephaBayCli } from "../src/commands/AlephaBayCli.ts";
import { ControlServer } from "../src/control/ControlServer.ts";
import { AlephaBayCore } from "../src/core/AlephaBayCore.ts";
import { BayDoctor } from "../src/core/BayDoctor.ts";
import { BayPaths } from "../src/core/BayPaths.ts";
import { ServiceManager } from "../src/core/ServiceManager.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { HostCommands } from "../src/ingress/HostCommands.ts";
import { MachineLink } from "../src/link/MachineLink.ts";
import { Runners } from "../src/runners/Runners.ts";
import { Stacks } from "../src/stacks/Stacks.ts";
import { Upgrader } from "../src/upgrade/Upgrader.ts";

describe("forbiddenInput", () => {
  it("refuses a Lore api module", () => {
    expect(
      forbiddenInput(
        "../lore/packages/@lore/core/src/api/services/HostJobs.ts",
      ),
    ).toContain("Lore server code");
    expect(
      forbiddenInput("/repo/lore/packages/@lore/ship/src/api/index.ts"),
    ).toContain("Lore server code");
  });

  it("refuses the ORM and database drivers", () => {
    expect(
      forbiddenInput("../framework/packages/alepha/src/orm/index.ts"),
    ).toBe("the Alepha ORM");
    expect(
      forbiddenInput("../node_modules/drizzle-orm/sqlite-core/index.js"),
    ).toBe("the package drizzle-orm");
    expect(forbiddenInput("../node_modules/postgres/src/index.js")).toBe(
      "the package postgres",
    );
    expect(forbiddenInput("../node_modules/@libsql/client/lib/x.js")).toBe(
      "the package @libsql/client",
    );
  });

  it("accepts the wire module, the framework and zod", () => {
    expect(
      forbiddenInput("../lore/packages/@lore/core/src/machine/index.ts"),
    ).toBeUndefined();
    expect(
      forbiddenInput("../framework/packages/alepha/src/command/index.ts"),
    ).toBeUndefined();
    expect(
      forbiddenInput("../node_modules/zod/v4/core/core.js"),
    ).toBeUndefined();
    // A name that only starts like a driver is not one.
    expect(
      forbiddenInput("../node_modules/pg-format/index.js"),
    ).toBeUndefined();
  });
});

describe("BayDoctor", () => {
  it("fails on one failure, turns a throw into a failure, and keeps order", async () => {
    const doctor = new BayDoctor();
    doctor.register({
      name: "a",
      docs: "operating#checking-the-host",
      run: () => ({ status: "ok", detail: "" }),
    });
    doctor.register({
      name: "b",
      docs: "operating#checking-the-host",
      run: () => ({ status: "skip", detail: "" }),
    });
    doctor.register({
      name: "c",
      docs: "operating#checking-the-host",
      run: () => {
        throw new Error("boom");
      },
    });
    const report = await doctor.run();
    expect(report.ok).toBe(false);
    expect(report.checks.map((it) => it.name)).toEqual(["a", "b", "c"]);
    // A failure ends with the section that explains it (#Q5268).
    expect(report.checks[2]).toEqual({
      name: "c",
      status: "fail",
      detail: "boom; see: bay docs operating#checking-the-host",
      docs: "operating#checking-the-host",
    });
    expect(report.checks[0]).toEqual({ name: "a", status: "ok", detail: "" });
  });

  it("passes with warnings and skips", async () => {
    const doctor = new BayDoctor();
    doctor.register({
      name: "a",
      docs: "operating#checking-the-host",
      run: () => ({ status: "warn", detail: "" }),
    });
    doctor.register({
      name: "b",
      docs: "operating#checking-the-host",
      run: () => ({ status: "skip", detail: "" }),
    });
    expect((await doctor.run()).ok).toBe(true);
  });

  it("refuses a check registered twice", () => {
    const doctor = new BayDoctor();
    doctor.register({
      name: "a",
      docs: "operating#checking-the-host",
      run: () => ({ status: "ok", detail: "" }),
    });
    expect(() =>
      doctor.register({
        name: "a",
        docs: "operating#checking-the-host",
        run: () => ({ status: "ok", detail: "" }),
      }),
    ).toThrow("twice");
  });
});

describe("BayPaths", () => {
  it("puts a user-mode Bay under BAY_HOME", () => {
    const paths = Alepha.create({ env: { BAY_HOME: "/tmp/bay-home" } })
      .inject(BayPaths)
      .resolve(true);
    expect(paths).toEqual({
      mode: "user",
      config: "/tmp/bay-home/config/config.json",
      state: "/tmp/bay-home/data/state.json",
      socket: "/tmp/bay-home/data/control.sock",
      pidFile: "/tmp/bay-home/data/bay.pid",
      dataDir: "/tmp/bay-home/data",
    });
  });

  it("dials BAY_SOCKET first, then the user's own socket", () => {
    const fromSocket = Alepha.create({
      env: { BAY_SOCKET: "/srv/apps/control.sock" },
    }).inject(BayPaths);
    expect(fromSocket.controlSocket()).toBe("/srv/apps/control.sock");

    const fromHome = Alepha.create({
      env: { BAY_SOCKET: "", BAY_HOME: "/tmp/bay-home-none" },
    }).inject(BayPaths);
    expect(fromHome.controlSocket(true)).toBe(
      "/tmp/bay-home-none/data/control.sock",
    );
  });

  it("forces user mode with --user", () => {
    expect(Alepha.create().inject(BayPaths).mode(true)).toBe("user");
  });
});

describe("ServiceManager", () => {
  it("drives systemd per mode", () => {
    class SystemdManager extends ServiceManager {
      override supervisor() {
        return "systemd" as const;
      }
    }
    const services = Alepha.create()
      .with({ provide: ShellProvider, use: BunShellProvider })
      .inject(SystemdManager);
    expect(services.command("restart", "system")?.cmd).toEqual([
      "systemctl",
      "restart",
      "bay.service",
    ]);
    expect(services.command("stop", "user")?.cmd).toEqual([
      "systemctl",
      "--user",
      "stop",
      "bay.service",
    ]);
  });

  it("has nothing to drive without a supervisor", () => {
    class NoSupervisorManager extends ServiceManager {
      override supervisor() {
        return "none" as const;
      }
    }
    const services = Alepha.create()
      .with({ provide: ShellProvider, use: BunShellProvider })
      .inject(NoSupervisorManager);
    expect(services.command("start", "user")).toBeUndefined();
  });
});

describe("AlephaBayCli module split & ShellProvider (#Q5448)", () => {
  it("loads CLI commands and doctor checks without instantiating daemon services", async () => {
    const alepha = Alepha.create().with(AlephaBayCli);
    await alepha.start();
    const checks = alepha.inject(BayDoctor).list();
    expect(checks.length).toBeGreaterThan(10);
    for (const daemonService of [
      BayDaemon,
      ControlServer,
      Apps,
      Backups,
      Stacks,
      Runners,
      MachineLink,
      Upgrader,
    ]) {
      expect(alepha.has(daemonService)).toBe(false);
    }
    await alepha.stop();
  });

  it("substitutes ShellProvider with MemoryShellProvider in unit tests", async () => {
    const alepha = Alepha.create()
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with(AlephaBayCore);
    await alepha.start();
    const shell = alepha.inject(MemoryShellProvider);
    const services = alepha.inject(ServiceManager);
    const host = alepha.inject(HostCommands);

    await services.run({ cmd: ["systemctl", "restart", "bay.service"] });
    await host.run(["nft", "list", "table", "inet", "bay_frontdoor"]);
    expect(shell.wasCalled("systemctl restart bay.service")).toBe(true);
    expect(shell.wasCalled("nft list table inet bay_frontdoor")).toBe(true);
    await alepha.stop();
  });
});
