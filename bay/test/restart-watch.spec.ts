import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Alepha } from "alepha";

import { ControlClient } from "../src/control/ControlClient.ts";
import { BayPaths } from "../src/core/BayPaths.ts";
import { ServiceManager } from "../src/core/ServiceManager.ts";
import { InstallLayout } from "../src/upgrade/InstallLayout.ts";
import { RestartWatch } from "../src/upgrade/RestartWatch.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "bay-fixture.ts");
const FROM = { version: "1.0.0", bun: "0.0.1" };
const TO = { version: "1.1.0", bun: "0.0.2" };

let home: string;
const saved = { ...process.env };

beforeEach(async () => {
  // Short: a Unix socket's path has about a hundred characters.
  home = await mkdtemp(join(tmpdir(), "bay-w-"));
  process.env.BAY_HOME = home;
  delete process.env.BAY_PREFIX;
  delete process.env.BAY_SHIM;
});

afterEach(async () => {
  process.env = { ...saved };
  await rm(home, { recursive: true, force: true });
});

describe("RestartWatch", () => {
  const create = async (
    answers: () => { version: string; pid: number } | undefined,
    timeout = "400",
  ) => {
    process.env.BAY_HANDOFF_TIMEOUT_MS = timeout;
    const alepha = Alepha.create();
    const layout = alepha.inject(InstallLayout);
    const install = layout.resolve("user");
    await layout.activate(install, TO.version, TO.bun);
    const restarts: string[][] = [];
    const services = alepha.inject(ServiceManager);
    services.command = () => ({ cmd: ["restart"] });
    services.run = async (command) => void restarts.push(command.cmd);
    alepha.inject(ControlClient).request = (async () => {
      const answer = answers();
      if (!answer) throw new Error("no Bay answers");
      return answer;
    }) as never;
    const watch = alepha.inject(RestartWatch);
    watch.steadyMillis = 100;
    watch.pollMillis = 10;
    const links = async () => [
      await layout.active(install),
      await layout.activeBun(install),
    ];
    return {
      run: () =>
        watch.run(alepha.inject(BayPaths).resolve(true), FROM, TO.version),
      restarts,
      links,
      layout,
      install,
    };
  };

  it("leaves a version that serves alone", async () => {
    const ctx = await create(() => ({ version: TO.version, pid: 7 }));
    expect(await ctx.run()).toBe("serves");
    expect(ctx.restarts).toEqual([]);
    expect(await ctx.links()).toEqual([TO.version, TO.bun]);
  });

  it("goes back, version and Bun, when nothing answers", async () => {
    const ctx = await create(() => undefined);
    expect(await ctx.run()).toBe("rolled-back");
    expect(ctx.restarts).toEqual([["restart"]]);
    expect(await ctx.links()).toEqual([FROM.version, FROM.bun]);
  });

  it("does not take one that crashes and starts again for one that serves", async () => {
    // Each answer from another process: launchd's KeepAlive.
    let pid = 1;
    const ctx = await create(() => {
      pid += 1;
      return { version: TO.version, pid };
    });
    expect(await ctx.run()).toBe("rolled-back");
    expect(await ctx.links()).toEqual([FROM.version, FROM.bun]);
  });

  it("does not count the old one, still stopping, nor its time", async () => {
    const started = Date.now();
    const ctx = await create(() => {
      const elapsed = Date.now() - started;
      if (elapsed < 600) return { version: FROM.version, pid: 1 };
      return { version: TO.version, pid: 2 };
    });
    expect(await ctx.run()).toBe("serves");
    expect(ctx.restarts).toEqual([]);
  });

  it("never undoes a later upgrade", async () => {
    const ctx = await create(() => undefined);
    await ctx.layout.activate(ctx.install, "1.2.0", "0.0.3");
    expect(await ctx.run()).toBe("superseded");
    expect(ctx.restarts).toEqual([]);
    expect(await ctx.links()).toEqual(["1.2.0", "0.0.3"]);
  });
});

/**
 * The real thing: launchd, between real processes, under a LaunchAgent and a
 * home of its own (`BAY_LAUNCHD_LABEL`, `BAY_HOME`), never the machine's Bay.
 * On a Mac, and only when asked, since it registers a job with the login
 * session:
 *
 *     BAY_LAUNCHD_SPEC=1 bun test --timeout 120000 test/restart-watch.spec.ts
 */
describe.skipIf(
  process.platform !== "darwin" || process.env.BAY_LAUNCHD_SPEC !== "1",
)("an upgrade under launchd", () => {
  const label = `dev.alepha.bay.spec-${process.pid}`;
  const domain = `gui/${process.getuid?.()}`;
  const control = Alepha.create().inject(ControlClient);

  afterEach(async () => {
    await Bun.spawn(["launchctl", "bootout", `${domain}/${label}`], {
      stderr: "ignore",
    }).exited;
  });

  const lay = async (version: string, bun: string, script: string) => {
    const root = join(home, "install");
    const pkg = join(
      root,
      "versions",
      version,
      "node_modules",
      "@alepha",
      "bay",
    );
    await mkdir(join(pkg, "dist"), { recursive: true });
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@alepha/bay", version, bay: { bun } }),
    );
    await writeFile(join(pkg, "dist", "bay.js"), script);
    await mkdir(join(root, "bun", bun), { recursive: true });
    await symlink(process.execPath, join(root, "bun", bun, "bun"));
  };

  const bay = (version: string, extra = "") =>
    `process.env.FIXTURE_VERSION = ${JSON.stringify(version)};
process.env.FIXTURE_LIMIT_TOOLS = "1";
${extra}
await import(${JSON.stringify(FIXTURE)});
`;

  const status = () =>
    control
      .request<{ version: string; pid: number }>(
        join(home, "data", "control.sock"),
        "GET",
        "/v1/status",
        undefined,
        2_000,
      )
      .catch(() => undefined);

  const until = async (
    what: string,
    check: () => Promise<unknown>,
    ms = 60_000,
  ) => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) {
        const log = await readFile(join(home, "bay.log"), "utf8");
        throw new Error(`never ${what}:\n${log}`);
      }
      await Bun.sleep(200);
    }
  };

  /** Start 1.0.0 as a LaunchAgent, then ask it for 1.1.0, `script`. */
  const upgradeTo = async (script: string) => {
    await lay(FROM.version, FROM.bun, bay(FROM.version));
    await lay(TO.version, TO.bun, script);
    const root = join(home, "install");
    const alepha = Alepha.create();
    const layout = alepha.inject(InstallLayout);
    const install = layout.resolve("user");
    await layout.activate(install, FROM.version, FROM.bun);
    await mkdir(dirname(install.shim), { recursive: true });
    await writeFile(install.shim, layout.shimScript(install), { mode: 0o755 });
    const plist = join(home, "agent.plist");
    const env = {
      BAY_HOME: home,
      BAY_LAUNCHD_LABEL: label,
      // launchd starts a job again no sooner than 10 s after its last start.
      BAY_HANDOFF_TIMEOUT_MS: "20000",
      NODE_ENV: "production",
      PATH: process.env.PATH ?? "",
    };
    await writeFile(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${install.shim}</string><string>start</string><string>--foreground</string><string>--user</string></array>
<key>EnvironmentVariables</key><dict>${Object.entries(env)
        .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
        .join("")}</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>${join(home, "bay.log")}</string>
<key>StandardErrorPath</key><string>${join(home, "bay.log")}</string>
</dict></plist>`,
    );
    const loaded = Bun.spawn(["launchctl", "bootstrap", domain, plist]);
    expect(await loaded.exited).toBe(0);
    await until("started", status);
    expect((await status())?.version).toBe(FROM.version);
    const answer = await control.request<{ outcome: string }>(
      join(home, "data", "control.sock"),
      "POST",
      "/v1/upgrade",
      { version: TO.version },
    );
    expect(answer.outcome).toBe("restarting");
    return {
      current: () => readlink(join(root, "current")),
      bun: () => readlink(join(root, "bun", "current")),
      log: () => readFile(join(home, "bay.log"), "utf8"),
      state: async () =>
        JSON.parse(await readFile(join(home, "data", "state.json"), "utf8")),
    };
  };

  it("keeps a version that serves", async () => {
    const ctx = await upgradeTo(bay(TO.version));
    await until("moved", async () => (await status())?.version === TO.version);
    const pid = (await status())?.pid;
    // Past the time the watch has to undo it.
    await Bun.sleep(25_000);
    expect(await status()).toMatchObject({ version: TO.version, pid });
    expect(await ctx.current()).toBe("versions/1.1.0");
    const left = Bun.spawnSync(["pgrep", "-f", `${home}.*upgrade-watch`]);
    expect(left.stdout.toString()).toBe("");
  });

  for (const [what, script] of [
    ["exits at start", "process.exit(3);\n"],
    ["starts and never serves", "setInterval(() => {}, 1 << 30);\n"],
    [
      "serves for a second, then crashes",
      bay(TO.version, 'process.env.FIXTURE_CRASH_MS = "1000";'),
    ],
  ] as const) {
    it(`goes back when the new version ${what}`, async () => {
      const ctx = await upgradeTo(script);
      await until("left", async () =>
        (await ctx.current()).endsWith(TO.version),
      );
      await until("came back", async () =>
        (await ctx.current()).endsWith(FROM.version),
      );
      expect(await ctx.bun()).toBe(FROM.bun);
      await until(
        "served again",
        async () => (await status())?.version === FROM.version,
      );
      // Its later parts start after the socket answers.
      await until(
        "remembered the failure",
        async () =>
          (await ctx.state()).autoUpgrade.skipped?.version === TO.version,
      );
    });
  }
});
