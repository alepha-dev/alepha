import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { AppProxy } from "../src/apps/AppProxy.ts";
import { ListenerDivert } from "../src/apps/ListenerDivert.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon, type DaemonPart } from "../src/daemon/BayDaemon.ts";
import { stackEnvRecordSchema } from "../src/schemas/stateSchema.ts";
import { StackCommands } from "../src/stacks/StackCommands.ts";
import { StackTcpSync } from "../src/stacks/StackTcpSync.ts";

class RecordingDivert extends ListenerDivert {
  public left: number[][] = [];
  override async leave(ports: number[]): Promise<void> {
    this.left.push(ports);
  }
  public settled: number[] = [];
  override settle(port: number): void {
    this.settled.push(port);
  }
}

/** Apps run on Linux only: `ConfigStore` refuses a config that turns them on. */
const onLinux = it.skipIf(process.platform !== "linux");

/** Another process on `port`, answering "other". */
const other = async (port: number) => {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `Bun.serve({ port: ${port}, hostname: "127.0.0.1", reusePort: true, fetch: () => new Response("other") }); console.log("up");`,
    ],
    { stdout: "pipe" },
  );
  await child.stdout.getReader().read();
  return child;
};

/** Who answers `count` new connections. */
const answers = async (port: number, count = 60) => {
  const seen = { own: 0, other: 0 };
  for (let i = 0; i < count; i++) {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { connection: "close" },
    });
    seen[(await response.text()) as "own" | "other"] += 1;
  }
  return seen;
};

const TABLE = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0
   1: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1 0 100 0 0 10 0
   2: 0100007F:1F90 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 333 1 0 20 4 30 10 -1
   3: 0100007F:1F91 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 444 1 0 100 0 0 10 0
`;

describe("ListenerDivert", () => {
  it("reads the listeners of a port, and no open connection", () => {
    expect(ListenerDivert.listening(TABLE, 8080)).toEqual([
      { address: "0100007F:1F90", inode: "111" },
      { address: "0100007F:1F90", inode: "222" },
    ]);
    expect(ListenerDivert.listening(TABLE, 80)).toEqual([]);
  });

  onLinux(
    "sends every new connection to the second listener, until it is settled",
    async () => {
      const divert = Alepha.create().inject(ListenerDivert);
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        reusePort: true,
        fetch: () => new Response("own"),
      });
      const port = server.port!;
      // Alone, there is nobody to send them to, and nothing to wait for.
      divert.settleMillis = 60_000;
      await divert.leave([port]);
      expect((await answers(port, 5)).own).toBe(5);

      divert.settleMillis = 0;
      const child = await other(port);
      try {
        const shared = await answers(port);
        expect(shared.own).toBeGreaterThan(0);
        expect(shared.other).toBeGreaterThan(0);

        await divert.leave([port]);
        expect(await answers(port)).toEqual({ own: 0, other: 60 });

        divert.settle(port);
        expect((await answers(port)).own).toBeGreaterThan(0);
      } finally {
        child.kill();
        await child.exited;
        await server.stop(true);
      }
    },
  );

  onLinux(
    "leaves to its successor, never to itself when it gives up taking over",
    async () => {
      const alepha = Alepha.create().with({
        provide: ListenerDivert,
        use: RecordingDivert,
      });
      const divert = alepha.inject(ListenerDivert) as RecordingDivert;
      const proxy = alepha.inject(AppProxy);
      await alepha.start();
      const dir = await mkdtemp(join(tmpdir(), "bay-divert-"));
      const file = join(dir, "config.json");
      // Under 32768, where Linux starts giving outgoing connections theirs.
      const port = 26_000 + Math.floor(Math.random() * 6_000);
      await writeFile(
        file,
        JSON.stringify({
          apps: { enabled: true, proxy: { bind: "127.0.0.1", port } },
        }),
      );
      await alepha.inject(ConfigStore).load(file);
      const { parts } = alepha.inject(BayDaemon) as unknown as {
        parts: DaemonPart[];
      };
      const part = (name: string) => parts.find((it) => it.name === name)!;
      const paths = { dataDir: dir } as BayPathSet;

      await part("proxy").start({ paths, takingOver: true });
      await proxy.stop();
      expect(divert.left).toEqual([]);

      await part("proxy").start({ paths, takingOver: true });
      await part("proxy-settle").start({ paths });
      await proxy.stop();
      expect(divert.left).toEqual([[port]]);
      await rm(dir, { recursive: true, force: true });
    },
  );

  onLinux("leaves the stacks' TCP ports the same way", async () => {
    const alepha = Alepha.create().with({
      provide: ListenerDivert,
      use: RecordingDivert,
    });
    const divert = alepha.inject(ListenerDivert) as RecordingDivert;
    alepha.inject(StackCommands);
    const { tcp } = alepha.inject(StackTcpSync);
    tcp.hostname = "127.0.0.1";
    await alepha.start();
    const dir = await mkdtemp(join(tmpdir(), "bay-divert-"));
    const file = join(dir, "config.json");
    const port = 26_000 + Math.floor(Math.random() * 6_000);
    await writeFile(file, JSON.stringify({ apps: { enabled: true } }));
    await alepha.inject(ConfigStore).load(file);
    const state = alepha.inject(StateStore);
    await state.load(join(dir, "state.json"));
    await state.update((s) => {
      s.stacks["crm/production"] = stackEnvRecordSchema.parse({
        stack: "crm",
        env: "production",
        tcp: { [port]: 1 },
      });
    });
    const { parts } = alepha.inject(BayDaemon) as unknown as {
      parts: DaemonPart[];
    };
    const part = (name: string) => parts.find((it) => it.name === name)!;
    const paths = { dataDir: dir } as BayPathSet;

    await part("stacks-tcp").start({ paths, takingOver: true });
    expect(tcp.ports()).toEqual([port]);
    await part("stacks-tcp").stop();
    expect(tcp.ports()).toEqual([]);
    expect(divert.left).toEqual([]);

    await part("stacks-tcp").start({ paths, takingOver: true });
    await part("stacks").start({ paths });
    expect(divert.settled).toEqual([port]);
    await part("stacks").stop();
    await part("stacks-tcp").stop();
    expect(divert.left).toEqual([[port]]);
    await rm(dir, { recursive: true, force: true });
  });
});
