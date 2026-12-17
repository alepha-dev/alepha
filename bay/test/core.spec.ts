import { describe, expect, it } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, AlephaError } from "alepha";
import { CommandError } from "alepha/command";
import { MemoryShellProvider, ShellProvider } from "alepha/system";

import { forbiddenInput } from "../scripts/build.ts";
import { Apps } from "../src/apps/Apps.ts";
import { Backups } from "../src/backups/Backups.ts";
import { AtomicFileWriter } from "../src/core/AtomicFileWriter.ts";
import { BayDoctor } from "../src/core/BayDoctor.ts";
import { BayPaths } from "../src/core/BayPaths.ts";
import { ServiceManager } from "../src/core/ServiceManager.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import {
  BackupRefused,
  ControlError,
  ControlRefusal,
  DeployFailure,
  DockerError,
  LedgerBusy,
} from "../src/errors/BayErrors.ts";
import { AlephaBayCli } from "../src/index.ts";
import { MachineLink } from "../src/link/MachineLink.ts";
import { Runners } from "../src/runners/Runners.ts";
import { Stacks } from "../src/stacks/Stacks.ts";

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
    const doctor = Alepha.create().inject(BayDoctor);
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
    const doctor = Alepha.create().inject(BayDoctor);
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
    const doctor = Alepha.create().inject(BayDoctor);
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
    const paths = Alepha.create({
      env: { BAY_HOME: "/tmp/bay-home" },
    })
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
    expect(
      Alepha.create({
        env: { BAY_SOCKET: "/srv/apps/control.sock" },
      })
        .inject(BayPaths)
        .controlSocket(),
    ).toBe("/srv/apps/control.sock");
    expect(
      Alepha.create({
        env: { BAY_HOME: "/tmp/bay-home-none" },
      })
        .inject(BayPaths)
        .controlSocket(true),
    ).toBe("/tmp/bay-home-none/data/control.sock");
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
    const services = Alepha.create().inject(SystemdManager);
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
    const services = Alepha.create().inject(NoSupervisorManager);
    expect(services.command("start", "user")).toBeUndefined();
  });

  it("runs commands through ShellProvider so unit tests can substitute MemoryShellProvider", async () => {
    const alepha = Alepha.create().with({
      provide: ShellProvider,
      use: MemoryShellProvider,
    });
    const shell = alepha.inject(MemoryShellProvider);
    const services = alepha.inject(ServiceManager);
    await services.run({ cmd: ["systemctl", "restart", "bay.service"] });
    expect(shell.wasCalled("systemctl restart bay.service")).toBe(true);
  });
});

describe("AlephaBayCli", () => {
  it("does not instantiate daemon services when starting a CLI container (#Q5448)", async () => {
    const alepha = Alepha.create().with(AlephaBayCli);
    await alepha.start();
    expect(alepha.has(BayPaths)).toBe(true);
    for (const daemonService of [
      BayDaemon,
      Apps,
      Backups,
      Stacks,
      Runners,
      MachineLink,
    ]) {
      expect(alepha.has(daemonService)).toBe(false);
    }
  });
});

describe("AtomicFileWriter (#Q5449)", () => {
  it("writes sync/async files with explicit mode and cleans up failed writeWith temps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bay-atomic-"));
    try {
      const writer = Alepha.create().inject(AtomicFileWriter);
      const a = join(dir, "nested", "secret.txt");
      await writer.write(a, "hello", { mode: 0o400 });
      expect(readFileSync(a, "utf8")).toBe("hello");
      expect(statSync(a).mode & 0o777).toBe(0o400);

      const b = join(dir, "state.json");
      writer.writeJsonSync(b, { ok: true }, { mode: 0o600 });
      expect(JSON.parse(readFileSync(b, "utf8"))).toEqual({ ok: true });
      expect(statSync(b).mode & 0o777).toBe(0o600);

      const c = join(dir, "stream.tar.gz");
      const err = await writer
        .writeWith(
          c,
          async (tmp) => {
            expect(tmp.endsWith(".part")).toBe(true);
            throw new AlephaError("aborted stream");
          },
          { suffix: ".part" },
        )
        .catch((e: Error) => e);
      expect(err).toBeInstanceOf(AlephaError);
      expect((err as Error).message).toBe("aborted stream");
      expect(readdirSync(dir).some((f) => f.endsWith(".part"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Bay $error hierarchy (#Q5449)", () => {
  it("preserves inheritance and typed .data payloads", () => {
    const backup = new BackupRefused("no target");
    expect(backup).toBeInstanceOf(ControlRefusal);
    expect(backup).toBeInstanceOf(AlephaError);
    expect(backup.data.status).toBe(412);

    const busy = new LedgerBusy("deploy running");
    expect(busy).toBeInstanceOf(ControlRefusal);
    expect(busy.data.status).toBe(503);

    const ctrl = new ControlError({ status: 403 }, { message: "denied" });
    expect(ctrl).toBeInstanceOf(CommandError);
    expect(ctrl.data.status).toBe(403);

    const docker = new DockerError({
      status: 404,
      detail: "no such container",
    });
    expect(docker.message).toBe("docker: 404 no such container");
    expect(docker.data.status).toBe(404);

    const fail = new DeployFailure(
      { running: true, rolledBackTo: "r1" },
      { message: "bad" },
    );
    expect(fail.data).toEqual({ running: true, rolledBackTo: "r1" });
    expect(fail.message).toBe("bad");
  });
});
