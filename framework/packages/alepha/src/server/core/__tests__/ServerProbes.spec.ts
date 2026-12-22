import { $hook, Alepha, AlephaError } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import {
  $action,
  AlephaServer,
  NodeHttpServerProvider,
  ServerLoggerProvider,
  ServerNotReadyError,
  ServerNotReadyProvider,
  ServerProvider,
  ServiceUnavailableError,
} from "alepha/server";
import { describe, it } from "vitest";

/**
 * A promise the spec resolves by hand, to hold a lifecycle hook open.
 */
const gate = () => {
  let open!: () => void;
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, closed };
};

/**
 * Fetch `path` once the app's own listener is bound, since the spec starts
 * the app without awaiting it. Before that, `hostname` names the default port
 * 3000, where any other app of the machine may answer in its place (#Q5939).
 */
const firstAnswer = async (alepha: Alepha, path: string): Promise<Response> => {
  const server = alepha.inject(NodeHttpServerProvider);
  for (let i = 0; i < 200; i++) {
    if (server.server?.listening) {
      return await fetch(`${server.hostname}${path}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new AlephaError(`The server never listened, to answer ${path}`);
};

/**
 * `/livez` and `/readyz` (#Q3348), with `ServerNotReadyProvider` registered
 * by hand: it is left out under test (`server/core/index.ts`), and a spec
 * without it would prove nothing about the 503s it answers.
 */
describe("liveness and readiness probes", () => {
  it("answers /livez while a start hook still runs, when /readyz and /health answer 503", async ({
    expect,
  }) => {
    const starting = gate();

    class SlowMigrations {
      public readonly start = $hook({
        on: "start",
        handler: () => starting.closed,
      });
    }

    // ⚠️ Registered BEFORE the server: hooks of one priority run in
    // registration order, so this is the case where only the listener's
    // explicit `priority: "first"` lets `/livez` answer during the hook.
    const alepha = Alepha.create()
      .with(SlowMigrations)
      .with(AlephaServer)
      .with(ServerNotReadyProvider);
    const server = alepha.inject(ServerProvider);
    const started = alepha.start();

    try {
      const live = await firstAnswer(alepha, "/livez");
      expect(live.status).toBe(200);
      expect((await live.json()).ready).toBe(false);

      expect((await fetch(`${server.hostname}/readyz`)).status).toBe(503);
      expect((await fetch(`${server.hostname}/health`)).status).toBe(503);
      expect((await fetch(`${server.hostname}/healthz`)).status).toBe(503);

      starting.open();
      await started;

      expect((await fetch(`${server.hostname}/readyz`)).status).toBe(200);
      expect((await fetch(`${server.hostname}/livez`)).status).toBe(200);
    } finally {
      starting.open();
      await started.catch(() => undefined);
      await alepha.stop();
    }
  });

  it("answers /readyz 503 from the moment stop() begins, while /livez still answers", async ({
    expect,
  }) => {
    const stopping = gate();
    let stopReached!: () => void;
    const reached = new Promise<void>((resolve) => {
      stopReached = resolve;
    });

    class SlowDrain {
      // First, so the listener's own stop hook has not run yet: the
      // connection the probe uses is still served.
      public readonly stop = $hook({
        on: "stop",
        priority: "first",
        handler: async () => {
          stopReached();
          await stopping.closed;
        },
      });
    }

    const alepha = Alepha.create()
      .with(AlephaServer)
      .with(ServerNotReadyProvider)
      .with(SlowDrain);
    const server = alepha.inject(ServerProvider);
    await alepha.start();
    const base = server.hostname;

    expect((await fetch(`${base}/readyz`)).status).toBe(200);
    expect(alepha.isStopping()).toBe(false);

    const stopped = alepha.stop();
    try {
      await reached;
      expect(alepha.isStopping()).toBe(true);
      // Still "ready" by the old signal, which is why `/readyz` reads the
      // stopping state instead.
      expect(alepha.isReady()).toBe(true);

      const ready = await fetch(`${base}/readyz`);
      expect(ready.status).toBe(503);
      expect((await fetch(`${base}/livez`)).status).toBe(200);
    } finally {
      stopping.open();
      await stopped;
    }
    expect(alepha.isStopping()).toBe(false);
  });
});

/**
 * The lifecycle's 503 is expected, not a fault (#Q5330): a probe polling a
 * starting app met it at every deploy, and each one was logged at `error`
 * with a stack, which an error reporter then counted as a crash.
 */
describe("the lifecycle's 503 is not a crash", () => {
  class Errors {
    public readonly seen: Error[] = [];
    public readonly onError = $hook({
      on: "server:request:error",
      handler: ({ error }) => {
        this.seen.push(error);
      },
    });
  }

  class Api {
    public readonly ping = $action({
      method: "GET",
      path: "/ping",
      handler: () => "pong",
    });
    public readonly upstream = $action({
      method: "GET",
      path: "/upstream",
      handler: () => {
        // What `HttpClient` rebuilds from an upstream server that is starting.
        throw new ServerNotReadyError();
      },
    });
    public readonly down = $action({
      method: "GET",
      path: "/down",
      handler: () => {
        throw new ServiceUnavailableError("upstream down");
      },
    });
  }

  // `ServerLoggerProvider` too is left out under test, so registered by hand.
  const make = (...services: any[]) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "info" } })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with(AlephaServer)
      .with(ServerNotReadyProvider)
      .with(ServerLoggerProvider)
      .with(Errors)
      .with(Api);
    for (const service of services) alepha.with(service);
    return alepha;
  };

  it("raises a ServerNotReadyError before ready, logged at warn on a route and below info on a probe, never at error", async ({
    expect,
  }) => {
    const starting = gate();
    class SlowStart {
      public readonly start = $hook({
        on: "start",
        handler: () => starting.closed,
      });
    }

    const alepha = make(SlowStart);
    const server = alepha.inject(ServerProvider);
    const log = alepha.inject(MemoryDestinationProvider);
    const started = alepha.start();

    try {
      await firstAnswer(alepha, "/livez");
      expect((await fetch(`${server.hostname}/health`)).status).toBe(503);
      expect((await fetch(`${server.hostname}/readyz`)).status).toBe(503);
      const ping = await fetch(`${server.hostname}/api/ping`);
      expect(ping.status).toBe(503);
      expect(ping.headers.get("retry-after")).toBe("5");
      expect((await ping.json()).name).toBe("SERVER_NOT_READY");

      const seen = alepha.inject(Errors).seen;
      expect(seen).toHaveLength(3);
      for (const error of seen) {
        expect(error).toBeInstanceOf(ServerNotReadyError);
        // Still a 503 to anything that handles every 503 alike.
        expect(error).toBeInstanceOf(ServiceUnavailableError);
      }

      expect(log.logs.some((l) => l.level === "ERROR")).toBe(false);
      // The probes (`silent`) log below `info`; the app route logs at warn.
      const refused = log.logs.filter(
        (l) => l.message === "Request refused, server not ready",
      );
      expect(refused).toHaveLength(1);
      expect(refused[0].level).toBe("WARN");
      expect(refused[0].data).toMatchObject({
        status: 503,
        error: "SERVER_NOT_READY",
      });
    } finally {
      starting.open();
      await started.catch(() => undefined);
      await alepha.stop();
    }
  });

  it("raises a ServerNotReadyError on /readyz while stopping, not logged at error", async ({
    expect,
  }) => {
    const stopping = gate();
    let stopReached!: () => void;
    const reached = new Promise<void>((resolve) => {
      stopReached = resolve;
    });
    class SlowDrain {
      public readonly stop = $hook({
        on: "stop",
        priority: "first",
        handler: async () => {
          stopReached();
          await stopping.closed;
        },
      });
    }

    const alepha = make(SlowDrain);
    const server = alepha.inject(ServerProvider);
    const log = alepha.inject(MemoryDestinationProvider);
    await alepha.start();
    const base = server.hostname;

    const stopped = alepha.stop();
    try {
      await reached;
      const ready = await fetch(`${base}/readyz`);
      expect(ready.status).toBe(503);
      expect((await ready.json()).message).toBe("Server is stopping.");

      const seen = alepha.inject(Errors).seen;
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBeInstanceOf(ServerNotReadyError);
      expect(log.logs.some((l) => l.level === "ERROR")).toBe(false);
    } finally {
      stopping.open();
      await stopped;
    }
  });

  it("still logs a 503 the app throws itself at error", async ({ expect }) => {
    const alepha = make();
    const server = alepha.inject(ServerProvider);
    const log = alepha.inject(MemoryDestinationProvider);
    await alepha.start();

    try {
      const down = await fetch(`${server.hostname}/api/down`);
      expect(down.status).toBe(503);

      const seen = alepha.inject(Errors).seen;
      expect(seen).toHaveLength(1);
      expect(seen[0]).not.toBeInstanceOf(ServerNotReadyError);
      const failed = log.logs.find((l) => l.message === "Request has failed");
      expect(failed?.level).toBe("ERROR");
    } finally {
      await alepha.stop();
    }
  });

  it("logs at error an upstream server's not-ready 503 re-thrown by a ready server", async ({
    expect,
  }) => {
    const alepha = make();
    const server = alepha.inject(ServerProvider);
    const log = alepha.inject(MemoryDestinationProvider);
    await alepha.start();

    try {
      expect((await fetch(`${server.hostname}/api/upstream`)).status).toBe(503);
      const failed = log.logs.find((l) => l.message === "Request has failed");
      expect(failed?.level).toBe("ERROR");
    } finally {
      await alepha.stop();
    }
  });
});
