import { describe, expect, it } from "bun:test";

import { forbiddenInput } from "../scripts/build.ts";
import { BayDoctor } from "../src/core/BayDoctor.ts";
import { BayPaths } from "../src/core/BayPaths.ts";
import { ServiceManager } from "../src/core/ServiceManager.ts";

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
    const previous = process.env.BAY_HOME;
    process.env.BAY_HOME = "/tmp/bay-home";
    try {
      const paths = new BayPaths().resolve(true);
      expect(paths).toEqual({
        mode: "user",
        config: "/tmp/bay-home/config/config.json",
        state: "/tmp/bay-home/data/state.json",
        socket: "/tmp/bay-home/data/control.sock",
        pidFile: "/tmp/bay-home/data/bay.pid",
        dataDir: "/tmp/bay-home/data",
      });
    } finally {
      if (previous === undefined) {
        delete process.env.BAY_HOME;
      } else {
        process.env.BAY_HOME = previous;
      }
    }
  });

  it("dials BAY_SOCKET first, then the user's own socket", () => {
    const previous = {
      socket: process.env.BAY_SOCKET,
      home: process.env.BAY_HOME,
    };
    try {
      process.env.BAY_SOCKET = "/srv/apps/control.sock";
      expect(new BayPaths().controlSocket()).toBe("/srv/apps/control.sock");
      delete process.env.BAY_SOCKET;
      process.env.BAY_HOME = "/tmp/bay-home-none";
      expect(new BayPaths().controlSocket(true)).toBe(
        "/tmp/bay-home-none/data/control.sock",
      );
    } finally {
      for (const [key, value] of [
        ["BAY_SOCKET", previous.socket],
        ["BAY_HOME", previous.home],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("forces user mode with --user", () => {
    expect(new BayPaths().mode(true)).toBe("user");
  });
});

describe("ServiceManager", () => {
  it("drives systemd per mode", () => {
    const services = new (class extends ServiceManager {
      override supervisor() {
        return "systemd" as const;
      }
    })();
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
    const services = new (class extends ServiceManager {
      override supervisor() {
        return "none" as const;
      }
    })();
    expect(services.command("start", "user")).toBeUndefined();
  });
});
