import { $hook, Alepha } from "alepha";
import {
  $serviceWorker,
  AlephaReactOffline,
  offlineOptions,
} from "alepha/react/offline";
import { describe, it } from "vitest";

import { DesktopServer } from "../DesktopServer.ts";
import { DesktopWorkerHost } from "../DesktopWorkerHost.ts";

/**
 * A server that reports a fixed origin, so the host runs under Node.
 */
class FixedServer extends DesktopServer {
  public override install(): void {}
  public override origin(): string | undefined {
    return "http://127.0.0.1:4321";
  }
}

const capability = "cd".repeat(32);

const setup = (entry: (host: DesktopWorkerHost) => Promise<unknown>) => {
  const posted: unknown[] = [];
  let listener: (event: { data: unknown }) => void = () => {};
  const env: Record<string, string | undefined> = {};
  const host: DesktopWorkerHost = new DesktopWorkerHost(
    {
      postMessage: (message) => posted.push(message),
      addEventListener: (_type, l) => {
        listener = l;
      },
    },
    () => entry(host),
    new FixedServer(),
    env,
  ).listen();
  const send = (data: unknown) => listener({ data });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  return { host, posted, send, settle, env };
};

describe("DesktopWorkerHost", () => {
  it("applies the env, starts after configure and answers ready, then stops through the hooks", async ({
    expect,
  }) => {
    const order: string[] = [];
    class App {
      protected readonly onStop = $hook({
        on: "stop",
        handler: () => void order.push("stop hook"),
      });
    }
    const { posted, send, settle, env } = setup(async (host) => {
      order.push("entry");
      host.attach(Alepha.create({ env: { LOG_LEVEL: "silent" } }).with(App), {
        configure: () => void order.push("configure"),
        ready: () => void order.push("ready"),
      });
    });

    send({
      type: "init",
      version: 1,
      name: "A",
      identifier: "a.b",
      env: { FOO: "bar" },
      defaults: { FOO: "ignored", BAZ: "qux" },
      paths: { data: "/d", logs: "/l", resources: "/r" },
      capability,
    });
    await settle();

    expect(env.FOO).toBe("bar");
    expect(env.BAZ).toBe("qux");
    expect(order).toEqual(["entry", "configure", "ready"]);
    expect(posted).toEqual([
      { type: "ready", version: 1, origin: "http://127.0.0.1:4321" },
    ]);

    send({ type: "stop" });
    await settle();
    expect(order).toContain("stop hook");
    expect(posted.at(-1)).toEqual({ type: "stopped" });
  });

  it("turns $serviceWorker off before configure: a window's origin changes at every launch", async ({
    expect,
  }) => {
    class App {
      offline = $serviceWorker();
    }
    let seen: boolean | undefined;
    const app = Alepha.create({ env: { LOG_LEVEL: "silent", SERVER_PORT: 0 } })
      .with(AlephaReactOffline)
      .with(App);
    const { send, settle } = setup(async (host) => {
      host.attach(app, {
        configure: (alepha) => {
          seen = alepha.store.get(offlineOptions).enabled;
        },
      });
    });

    send({
      type: "init",
      version: 1,
      name: "A",
      identifier: "a.b",
      env: {},
      defaults: {},
      paths: { data: "/d", logs: "/l", resources: "/r" },
      capability,
    });
    await settle();

    expect(seen).toBe(false);
    expect(app.store.get(offlineOptions).enabled).toBe(false);
    send({ type: "stop" });
    await settle();
  });

  it("refuses a second run() and run({ once: true })", ({ expect }) => {
    const { host } = setup(async () => {});
    expect(() => host.attach(Alepha.create(), { once: true })).toThrow(
      "once: true",
    );
    host.attach(Alepha.create(), undefined);
    expect(() => host.attach(Alepha.create(), undefined)).toThrow(
      "run() was called twice",
    );
  });

  it("answers failed for a malformed message and for a second init", async ({
    expect,
  }) => {
    const { posted, send, settle } = setup(async (host) => {
      host.attach(Alepha.create({ env: { LOG_LEVEL: "silent" } }), undefined);
    });

    send({ type: "nope" });
    send({
      type: "init",
      version: 1,
      name: "A",
      identifier: "a.b",
      env: {},
      defaults: {},
      paths: { data: "/d", logs: "/l", resources: "/r" },
      capability,
    });
    await settle();
    send({
      type: "init",
      version: 1,
      name: "A",
      identifier: "a.b",
      env: {},
      defaults: {},
      paths: { data: "/d", logs: "/l", resources: "/r" },
      capability,
    });
    await settle();

    expect(posted).toEqual([
      expect.objectContaining({ type: "failed", phase: "protocol" }),
      { type: "ready", version: 1, origin: "http://127.0.0.1:4321" },
      {
        type: "failed",
        phase: "protocol",
        message: "The desktop shell sent init twice.",
      },
    ]);
  });

  it("stops what started when a ready callback throws", async ({ expect }) => {
    let stopped = false;
    class App {
      protected readonly onStop = $hook({
        on: "stop",
        handler: () => void (stopped = true),
      });
    }
    const { posted, send, settle } = setup(async (host) => {
      host.attach(Alepha.create({ env: { LOG_LEVEL: "silent" } }).with(App), {
        ready: () => {
          throw new Error("ready broke");
        },
      });
    });

    send({
      type: "init",
      version: 1,
      name: "A",
      identifier: "a.b",
      env: {},
      defaults: {},
      paths: { data: "/d", logs: "/l", resources: "/r" },
      capability,
    });
    await settle();

    expect(stopped).toBe(true);
    expect(posted).toEqual([
      { type: "failed", phase: "start", message: "ready broke" },
    ]);
  });

  it("does not double-stop or post stopped after failed when stop arrives while init fails", async ({
    expect,
  }) => {
    let stopCount = 0;
    let releaseReady!: () => void;
    const readyGate = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    class App {
      protected readonly onStop = $hook({
        on: "stop",
        handler: () => {
          stopCount += 1;
        },
      });
    }
    const { posted, send, settle } = setup(async (host) => {
      host.attach(Alepha.create({ env: { LOG_LEVEL: "silent" } }).with(App), {
        ready: async () => {
          await readyGate;
          throw new Error("init failed while stopping");
        },
      });
    });

    send({
      type: "init",
      version: 1,
      name: "A",
      identifier: "a.b",
      env: {},
      defaults: {},
      paths: { data: "/d", logs: "/l", resources: "/r" },
      capability,
    });
    await settle();

    send({ type: "stop" });
    releaseReady();
    await settle();

    expect(stopCount).toBe(1);
    expect(posted).toEqual([
      {
        type: "failed",
        phase: "start",
        message: "init failed while stopping",
      },
    ]);
  });

  it("stops cleanly without posting ready when stop arrives while init succeeds", async ({
    expect,
  }) => {
    let stopCount = 0;
    let releaseReady!: () => void;
    const readyGate = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    class App {
      protected readonly onStop = $hook({
        on: "stop",
        handler: () => {
          stopCount += 1;
        },
      });
    }
    const { posted, send, settle } = setup(async (host) => {
      host.attach(Alepha.create({ env: { LOG_LEVEL: "silent" } }).with(App), {
        ready: async () => {
          await readyGate;
        },
      });
    });

    send({
      type: "init",
      version: 1,
      name: "A",
      identifier: "a.b",
      env: {},
      defaults: {},
      paths: { data: "/d", logs: "/l", resources: "/r" },
      capability,
    });
    await settle();

    send({ type: "stop" });
    releaseReady();
    await settle();

    expect(stopCount).toBe(1);
    expect(posted).toEqual([{ type: "stopped" }]);
  });
});
