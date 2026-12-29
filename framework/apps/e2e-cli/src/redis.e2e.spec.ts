import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { AlephaError } from "alepha";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WORK = join(ROOT, ".e2e-tmp/redis");
const APP = join(WORK, "app");
const DIST = join(APP, "dist");

/**
 * A string literal of `@redis/client` that survives minification.
 */
const CLIENT_MARKER = "Socket already opened";

/**
 * A string literal of `ws` that survives minification.
 */
const WS_MARKER = "WS_ERR_INVALID_CLOSE_CODE";

class Command {
  public static async run(
    command: string,
    args: string[],
    cwd: string,
    env: Record<string, string | undefined> = {},
  ): Promise<{ code: number | null; output: string }> {
    return new Promise((resolveCommand, reject) => {
      const child = spawn(command, args, {
        cwd,
        env: {
          ...process.env,
          NODE_ENV: "production",
          LOG_LEVEL: "error",
          CLAUDECODE: "",
          YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
          REDIS_URL: undefined,
          ...env,
        },
      });
      let output = "";
      const timeout = setTimeout(() => {
        child.kill();
        reject(new AlephaError(`${command} timed out: ${output.slice(-4000)}`));
      }, 240_000);
      child.stdout?.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr?.on("data", (chunk) => {
        output += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timeout);
        resolveCommand({ code, output });
      });
    });
  }

  public static async ok(
    command: string,
    args: string[],
    cwd: string,
  ): Promise<string> {
    const { code, output } = await Command.run(command, args, cwd, {
      NODE_ENV: "development",
    });
    if (code !== 0) {
      throw new AlephaError(
        `${command} exited ${code}: ${output.slice(-8000)}`,
      );
    }
    return output;
  }
}

/**
 * `alepha` ships `@redis/client` and `ws` in its own `dist/vendor` (#Q6475):
 * an app installs neither, and still talks to Redis and serves WebSockets.
 *
 * `@redis/client` is 447 KB minified, and the server build is minified and
 * bundled (`noExternal`). `NodeRedisProvider` imports it with `import()` on
 * connect, so a Node app that never sets `REDIS_URL` must carry it as a chunk
 * of its own and never load it. `ws` is the same for an app running on Bun,
 * which serves WebSockets itself. Proven on a packed `alepha`, as a consumer
 * would install it.
 */
describe("the bundled Node.js libraries, from a packed alepha", () => {
  beforeAll(async () => {
    await readFile(join(ROOT, "packages/alepha/dist/core/index.js"));
    await rm(WORK, { recursive: true, force: true });
    await mkdir(join(APP, "src"), { recursive: true });
    const tarball = join(WORK, "alepha.tgz");
    await Command.ok(
      "yarn",
      ["workspace", "alepha", "pack", "-o", tarball],
      ROOT,
    );
    await writeFile(
      join(APP, "package.json"),
      JSON.stringify({ name: "redis-lazy", private: true, type: "module" }),
    );
    await Command.ok(
      "npm",
      ["install", "--no-audit", "--no-fund", tarball],
      APP,
    );
    await writeFile(
      join(APP, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          allowImportingTsExtensions: true,
          noEmit: true,
          strict: true,
        },
      }),
    );
    // Redis and the WebSocket are reachable from the app, behind runtime
    // switches, so the bundler must keep them; without its switch nothing
    // ever connects, or serves. `PROBE_WS` echoes one message to itself.
    await writeFile(
      join(APP, "src/main.server.ts"),
      `import { Alepha, z } from "alepha";
import { AlephaRedis } from "alepha/redis";
import { ServerProvider } from "alepha/server";
import { $channel, $websocket } from "alepha/websocket";

const text = z.object({ content: z.text() });

class Echo {
  channel = $channel({ path: "/ws/echo", schema: { in: text, out: text } });
  socket = $websocket({
    channel: this.channel,
    handler: ({ message, reply }) => reply({ message }),
  });
}

const app = Alepha.create();
if (process.env.PROBE_REDIS) app.with(AlephaRedis);
if (process.env.PROBE_WS) app.with(Echo);
await app.start();
console.log("STARTED");
if (process.env.PROBE_WS) {
  const { hostname } = app.inject(ServerProvider);
  const socket = new WebSocket(hostname.replace("http", "ws") + "/ws/echo");
  socket.onopen = () => socket.send(JSON.stringify({ content: "hello" }));
  const content = await new Promise((resolve, reject) => {
    socket.onmessage = (event) => resolve(JSON.parse(event.data).content);
    socket.onerror = () => reject(new Error("the WebSocket failed"));
  });
  console.log("ECHO " + content);
  socket.close();
}
await app.stop();
`,
    );
    await writeFile(
      join(APP, "alepha.config.ts"),
      `import { defineConfig } from "alepha/cli/config";
export default defineConfig({ build: { sbom: true } });
`,
    );
    await Command.ok(
      process.execPath,
      [
        join(APP, "node_modules/alepha/dist/bin/index.js"),
        "build",
        "--runtime=node,bun",
      ],
      APP,
    );
  }, 600_000);

  afterAll(async () => {
    await rm(WORK, { recursive: true, force: true });
  });

  /**
   * Every JavaScript file a slice emitted, with its source.
   */
  const serverFiles = async (runtime = "node") => {
    const files: { path: string; source: string }[] = [];
    const walk = async (directory: string) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
          if (path !== join(DIST, "public")) await walk(path);
        } else if (/\.m?js$/.test(entry.name)) {
          files.push({ path, source: await readFile(path, "utf8") });
        }
      }
    };
    await walk(join(DIST, "server", runtime));
    return files;
  };

  it("installs neither library, and lists both in the app's SBOM", async () => {
    expect(existsSync(join(APP, "node_modules/ws"))).toBe(false);
    expect(existsSync(join(APP, "node_modules/@redis"))).toBe(false);

    const sbom = JSON.parse(
      await readFile(join(DIST, "sbom.cdx.json"), "utf8"),
    );
    const listed = sbom.components.map((it: { purl: string }) => it.purl);
    for (const name of ["@redis/client", "ws"]) {
      const { version } = JSON.parse(
        await readFile(
          join(APP, "node_modules/alepha/dist/vendor", name, "vendor.json"),
          "utf8",
        ),
      );
      expect(listed).toContain(
        `pkg:npm/${name.replace("@", "%40")}@${version}`,
      );
    }
  });

  it("serves a WebSocket on Node.js", async () => {
    const { code, output } = await Command.run(
      process.execPath,
      [join(DIST, "index.node.js")],
      APP,
      { PROBE_WS: "1", SERVER_PORT: "0" },
    );
    expect(output).toContain("ECHO hello");
    expect(code).toBe(0);
  });

  it("serves a WebSocket on Bun with the ws chunk deleted", async () => {
    const holders = (await serverFiles("bun")).filter((file) =>
      file.source.includes(WS_MARKER),
    );
    expect(holders).toHaveLength(1);
    await rm(holders[0].path);

    const { code, output } = await Command.run(
      "bun",
      [join(DIST, "index.bun.js")],
      APP,
      { PROBE_WS: "1", SERVER_PORT: "0" },
    );
    expect(output).toContain("ECHO hello");
    expect(code).toBe(0);
  });

  it("speaks to Redis with the bundled client", async () => {
    // No Redis runs beside this suite: a socket that reads the handshake says
    // enough, since the providers' own specs run against a real one.
    const received = Promise.withResolvers<string>();
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        received.resolve(chunk.toString());
        socket.end("-ERR probe\r\n");
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const child = spawn(process.execPath, [join(DIST, "index.node.js")], {
      cwd: APP,
      stdio: "ignore",
      env: {
        ...process.env,
        NODE_ENV: "production",
        LOG_LEVEL: "error",
        PROBE_REDIS: "1",
        REDIS_URL: `redis://127.0.0.1:${port}`,
      },
    });
    child.on("exit", (code) =>
      received.reject(new AlephaError(`exited ${code} before connecting`)),
    );
    try {
      expect(await received.promise).toContain("HELLO");
    } finally {
      child.kill();
      server.close();
    }
  });

  it("emits the client as a chunk of its own, apart from the entry", async () => {
    const files = await serverFiles();
    const holders = files.filter((file) => file.source.includes(CLIENT_MARKER));

    expect(holders).toHaveLength(1);
    expect(holders[0].path).not.toBe(join(DIST, "index.node.js"));
  });

  it("boots without REDIS_URL with the client chunk deleted, and the chunk is what a connect loads", async () => {
    const files = await serverFiles();
    const chunk = files.find((file) => file.source.includes(CLIENT_MARKER));
    expect(chunk).toBeDefined();
    await rm(chunk!.path);

    const without = await Command.run(
      process.execPath,
      [join(DIST, "index.node.js")],
      APP,
    );
    expect(without.output).toContain("STARTED");
    expect(without.code).toBe(0);

    // The same build, told to connect, now fails on the missing chunk:
    // the deleted file was the client, reached only by connecting.
    const connect = await Command.run(
      process.execPath,
      [join(DIST, "index.node.js")],
      APP,
      { PROBE_REDIS: "1", REDIS_URL: "redis://localhost:16379" },
    );
    expect(connect.code).not.toBe(0);
    expect(connect.output).not.toContain("STARTED");
    expect(connect.output).toContain(chunk!.path.split("/").at(-1));
  });
});
