import {
  $inject,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import {
  $action,
  $route,
  readRawBody,
  ServerProvider,
  serverRulesOptions,
} from "alepha/server";
import { FileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

// #Q5307: the server's runtime rules (#E215).

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

class Api {
  fs = $inject(FileSystemProvider);

  slow = $action({
    method: "GET",
    path: "/slow",
    handler: async () => {
      await sleep(40);
      return "ok";
    },
  });

  fast = $action({
    method: "POST",
    path: "/fast",
    schema: { body: z.object({ text: z.text({ maxLength: 100_000 }) }) },
    handler: () => "ok",
  });

  rawFast = $action({
    method: "POST",
    path: "/raw-fast",
    handler: async (request) => {
      const body = await readRawBody(request.raw);
      return String(body?.byteLength ?? 0);
    },
  });

  rawSlow = $action({
    method: "POST",
    path: "/raw-slow",
    handler: async (request) => {
      const body = await readRawBody(request.raw);
      await sleep(40);
      return String(body?.byteLength ?? 0);
    },
  });

  big = $route({
    method: "GET",
    path: "/big",
    handler: () => "x".repeat(3000),
  });

  download = $action({
    method: "GET",
    path: "/download",
    schema: { response: z.file() },
    handler: () =>
      this.fs.createFile({
        buffer: Buffer.from("y".repeat(3000)),
        name: "big.txt",
        type: "text/plain",
      }),
  });
}

const boot = async () => {
  const alepha = Alepha.create({ env: { SERVER_PORT: 0 } }).with(Api);
  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  alepha.store.mut(serverRulesOptions, (current) => ({
    ...current,
    "request.slow-action": { ...current["request.slow-action"], limit: 20 },
    "response.too-large": { ...current["response.too-large"], limit: 1000 },
  }));
  await alepha.start();
  return {
    alepha,
    violations,
    hostname: alepha.inject(ServerProvider).hostname,
  };
};

describe("server runtime rules", () => {
  it("request.slow-action: a handler over the limit, with what the database took", async ({
    expect,
  }) => {
    const { alepha, hostname, violations } = await boot();
    await fetch(`${hostname}/api/slow`);
    const violation = violations.expectOne("request.slow-action");
    expect(violation).toMatchObject({
      route: "/api/slow",
      method: "GET",
      limit: 20,
      unit: "ms",
      context: { dbQueries: 0, dbMs: 0 },
    });
    expect(violation.measured).toBeGreaterThanOrEqual(30);
    await alepha.stop();
  });

  it("request.slow-action: does not time the body's upload", async () => {
    const { alepha, hostname, violations } = await boot();
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent) {
          controller.close();
          return;
        }
        await sleep(60);
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify({ text: "z".repeat(10) })),
        );
        sent = true;
      },
    });
    await fetch(`${hostname}/api/fast`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    violations.expectNone("request.slow-action");
    await alepha.stop();
  });

  it("request.slow-action: does not time the body's upload on raw-body routes (readRawBody)", async ({
    expect,
  }) => {
    const { alepha, hostname, violations } = await boot();
    const payload = JSON.stringify({ text: "z".repeat(10) });
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent) {
          controller.close();
          return;
        }
        await sleep(60);
        controller.enqueue(new TextEncoder().encode(payload));
        sent = true;
      },
    });
    const response = await fetch(`${hostname}/api/raw-fast`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(await response.text()).toBe(String(payload.length));
    violations.expectNone("request.slow-action");
    await alepha.stop();
  });

  it("request.slow-action: still catches slow handler work after a slow raw-body upload", async ({
    expect,
  }) => {
    const { alepha, hostname, violations } = await boot();
    const payload = JSON.stringify({ text: "z".repeat(10) });
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent) {
          controller.close();
          return;
        }
        await sleep(120);
        controller.enqueue(new TextEncoder().encode(payload));
        sent = true;
      },
    });
    const response = await fetch(`${hostname}/api/raw-slow`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(await response.text()).toBe(String(payload.length));
    const violation = violations.expectOne("request.slow-action");
    expect(violation).toMatchObject({
      route: "/api/raw-slow",
      method: "POST",
      limit: 20,
      unit: "ms",
    });
    expect(violation.measured).toBeGreaterThanOrEqual(30);
    expect(violation.measured).toBeLessThan(110);
    await alepha.stop();
  });

  it("response.too-large: the body before compression", async ({ expect }) => {
    const { alepha, hostname, violations } = await boot();
    const response = await fetch(`${hostname}/big`, {
      headers: { "accept-encoding": "gzip" },
    });
    expect(response.headers.get("content-encoding")).toBe("gzip");
    await response.text();
    expect(violations.expectOne("response.too-large")).toMatchObject({
      route: "/big",
      measured: 3000,
      limit: 1000,
      unit: "bytes",
    });
    await alepha.stop();
  });

  it("response.too-large: skips a file reply", async ({ expect }) => {
    const { alepha, hostname, violations } = await boot();
    const response = await fetch(`${hostname}/api/download`);
    expect((await response.text()).length).toBe(3000);
    violations.expectNone("response.too-large");
    await alepha.stop();
  });
});
