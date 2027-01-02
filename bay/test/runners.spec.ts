import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MACHINE_WS_PATH } from "@lore/core/machine";
import { Alepha, AlephaError } from "alepha";
import { AlephaServerLinksClient } from "alepha/server/links";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { Ledger, LedgerBusy } from "../src/daemon/Ledger.ts";
import { BusyError } from "../src/errors/BayErrors.ts";
import type { JobSpec } from "../src/helpers/jobSpec.ts";
import { AlephaBay } from "../src/index.ts";
import { AgentRunner } from "../src/runners/AgentRunner.ts";
import { JobCgroups } from "../src/runners/JobCgroups.ts";
import { IdleGuard } from "../src/runners/JobInput.ts";
import { JobLog } from "../src/runners/JobLog.ts";
import { JobTemps } from "../src/runners/JobTemps.ts";
import { ProcessRunner } from "../src/runners/ProcessRunner.ts";
import { Runners } from "../src/runners/Runners.ts";
import { ToolProbes } from "../src/runners/ToolProbes.ts";
import { Workspaces } from "../src/runners/Workspaces.ts";
import { limitToolProbes } from "./fixtures/limitToolProbes.ts";

/**
 * The runner against a socket and an API that speak Lore's side, with a
 * fake `claude` on the jobs user's PATH: the job runs as this test's user
 * (Bay not root). The root half (a dedicated user, uid 0 refused, the
 * process group killed) runs in a Linux container, `runners-root.spec.ts`.
 */
const JOB = "0193a9c2-6c55-7000-8000-0000000000c1";
const JOB2 = "0193a9c2-6c55-7000-8000-0000000000c2";
const JOB3 = "0193a9c2-6c55-7000-8000-0000000000c3";
const CANCEL = "0193a9c2-6c55-7000-8000-0000000000d1";
const MESSAGE = "0193a9c2-6c55-7000-8000-0000000000d2";
const FIXTURE = join(import.meta.dir, "fixtures", "bay-fixture.ts");
const ACCOUNT = "sk-ant-oat01-abcdefghijklmnop";

const FAKE_CLAUDE = `#!/bin/sh
if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"email":"bot@example.app"}'; exit 0; fi
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi
echo '{"type":"system","subtype":"init"}'
while IFS= read -r line; do
  echo "temp: $TMPDIR $TMP $TEMP" >&2
  mkdir -p "$TMPDIR/read-only" && touch "$TMPDIR/read-only/left" && chmod 500 "$TMPDIR/read-only"
  case "$line" in
    *sleep-forever*) sleep 600 & wait ;;
  esac
  echo '{"type":"user"}'
  echo "env account: $CLAUDE_CODE_OAUTH_TOKEN" >&2
  echo "key set: \${LORE_JOB_KEY:+yes}" >&2
  echo "run key: $LORE_API_KEY at $LORE_URL" >&2
  echo '{"type":"result","is_error":false,"result":"all done","num_turns":2,"usage":{"input_tokens":10,"output_tokens":5}}'
done
`;

async function setup(specs: Record<string, Record<string, unknown>>) {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "bay-runners-")));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "claude"), FAKE_CLAUDE);
  await chmod(join(bin, "claude"), 0o755);
  const paths: BayPathSet = {
    mode: "user",
    config: join(dir, "config.json"),
    state: join(dir, "state.json"),
    socket: join(dir, "control.sock"),
    pidFile: join(dir, "bay.pid"),
    dataDir: join(dir, "data"),
  };
  const received: Array<Record<string, any>> = [];
  const results: Record<string, any> = {};
  const commands: Array<Record<string, unknown>> = [];
  let socket: { send: (text: string) => void } | undefined;
  const lore = Bun.serve({
    port: 0,
    async fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (pathname === MACHINE_WS_PATH) {
        return server.upgrade(request)
          ? undefined
          : new Response("no", { status: 400 });
      }
      if (pathname === "/api/_links") {
        return Response.json({
          prefix: "/api",
          actions: {
            machineJob: { path: "/machines/commands/:id/job" },
            machineGitToken: { path: "/machines/commands/:id/git-token" },
            machineResult: {
              path: "/machines/commands/:id/result",
              method: "POST",
              contentType: "multipart/form-data",
            },
          },
        });
      }
      const job = /\/machines\/commands\/([^/]+)\/job$/.exec(pathname);
      if (job) {
        const spec = specs[job[1]!];
        return spec
          ? Response.json({ id: job[1], ...spec })
          : new Response("no", { status: 404 });
      }
      const result = /\/machines\/commands\/([^/]+)\/result$/.exec(pathname);
      if (result) {
        const form = await request.formData();
        results[result[1]!] = JSON.parse(
          await (form.get("file") as File).text(),
        );
        return Response.json({ stored: true });
      }
      return new Response(`unknown ${pathname}`, { status: 404 });
    },
    websocket: {
      open(ws) {
        socket = ws;
      },
      message(ws, raw) {
        const frame = JSON.parse(String(raw));
        received.push(frame);
        if (frame.type === "hello") {
          ws.send(
            JSON.stringify({
              type: "welcome",
              machineId: "0193a9c2-6c55-7000-8000-000000000001",
            }),
          );
          for (const command of commands) ws.send(JSON.stringify(command));
        }
      },
    },
  });
  const loreUrl = `http://localhost:${lore.port}`;
  for (const spec of Object.values(specs)) {
    spec.mcpUrl ??= `${loreUrl}/mcp`;
  }
  await writeFile(
    paths.config,
    JSON.stringify({
      lore: { url: loreUrl, token: "mch_live_box" },
      metrics: { enabled: false },
      runners: {
        enabled: true,
        path: `${bin}:/usr/bin:/bin`,
        workDir: join(dir, "jobs"),
      },
    }),
  );
  const alepha = Alepha.create().with(AlephaServerLinksClient).with(AlephaBay);
  const daemon = alepha.inject(BayDaemon);
  await alepha.inject(ConfigStore).load(paths.config);
  await alepha.inject(StateStore).load(paths.state);
  const runners = alepha.inject(Runners);
  limitToolProbes(alepha);
  let running: Promise<void> | undefined;
  const start = () => {
    running = daemon.run(paths);
  };
  const until = async (what: () => unknown, ms = 10_000) => {
    const deadline = Date.now() + ms;
    while (!what()) {
      if (Date.now() > deadline) throw new Error("timed out");
      await Bun.sleep(25);
    }
  };
  const send = (
    id: string,
    kind: string,
    payload: Record<string, unknown> = {},
  ) => {
    const command = { type: "command", id, kind, payload };
    if (socket) socket.send(JSON.stringify(command));
    else commands.push(command);
  };
  const ack = (id: string) =>
    received.find(
      (f) => f.type === "ack" && f.id === id && f.status !== "running",
    );
  const logOf = (id: string, stream: string) =>
    received
      .filter((f) => f.type === "log" && f.id === id && f.stream === stream)
      .sort((a, b) => a.offset - b.offset)
      .reduce(
        (text, f) =>
          f.offset >= text.length
            ? text + f.data
            : text.slice(0, f.offset) + f.data,
        "",
      );
  const cleanup = async () => {
    await daemon.stop();
    await running;
    await lore.stop(true);
    execFileSync("chmod", ["-R", "u+w", dir]);
    await rm(dir, { recursive: true, force: true });
  };
  return {
    dir,
    paths,
    alepha,
    runners,
    received,
    results,
    start,
    send,
    until,
    ack,
    logOf,
    cleanup,
    loreUrl,
    daemon,
  };
}

const agent = (extra: Record<string, unknown> = {}) => ({
  kind: "agent",
  agent: "claude",
  project: "acme",
  workspace: "w1",
  key: "k".repeat(24),
  prompt: "Fix the login page",
  timeoutSeconds: 60,
  ...extra,
});

setDefaultTimeout(30_000);

/** The error a promise rejects with, or a failure when it resolves. */
const failure = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("it did not fail");
};

// As root, jobs need a dedicated user: runners-root.spec.ts covers that.
const asRoot = process.getuid?.() === 0;

describe.skipIf(asRoot)("runners", () => {
  it("stops the daemon once every queued state write is on disk, and the inventory's late write never lands (#Q5226)", async () => {
    const ctx = await setup({});
    const store = ctx.alepha.inject(StateStore) as unknown as {
      persist: (...args: unknown[]) => Promise<void>;
    };
    // Every write is slow, so one queued before the stop is still running
    // when the stop begins.
    const persist = store.persist.bind(store);
    store.persist = async (...args) => {
      await Bun.sleep(300);
      await persist(...args);
    };
    // The inventory's tool probe holds until released: the runners part
    // writes `state.runners` only after it, that is after the stop.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let probing = false;
    (
      ctx.alepha.inject(ToolProbes) as unknown as {
        readTools: () => Promise<unknown[]>;
      }
    ).readTools = async () => {
      probing = true;
      await gate;
      return [];
    };
    const state = ctx.alepha.inject(StateStore);
    const onDisk = async () =>
      JSON.parse(await readFile(ctx.paths.state, "utf8"));
    try {
      ctx.start();
      await ctx.until(() => probing);
      // A write queued before the stop, as the metrics reporter's or an
      // app's record would be: the stop resolves only once it is on disk.
      void state.update((it) => {
        it.version = "queued-before-the-stop";
      });
      await ctx.daemon.stop();
      expect((await onDisk()).version).toBe("queued-before-the-stop");

      release();
      await ctx.until(() => state.current.runners?.probedAt);
      await Bun.sleep(500);
      expect((await onDisk()).runners?.probedAt).toBeUndefined();
    } finally {
      release();
      await ctx.cleanup();
    }
  });

  /** A fake `claude` that answers its prompt with `turns`, then never exits. */
  const scripted = async (dir: string, turns: string) => {
    await writeFile(
      join(dir, "bin", "claude"),
      `#!/bin/sh
if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"email":"bot@example.app"}'; exit 0; fi
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi
read -r line
${turns}
exec sleep 599
`,
    );
  };
  const EMPTY_TURN = `echo '{"type":"system","subtype":"init"}'
echo '{"type":"result","is_error":false,"num_turns":0,"result":""}'`;

  it("keeps the quest a job is writing in its log, and none of its other partial messages (#Q6590)", async () => {
    const id = "0193a9c2-6c55-7000-8000-000000006590";
    const ctx = await setup({
      [id]: agent({
        agentAccount: { env: "ANTHROPIC_API_KEY", value: ACCOUNT },
      }),
    });
    const line = (event: Record<string, unknown>) =>
      `echo '${JSON.stringify({ type: "stream_event", event })}'`;
    const piece = (partial_json: string) =>
      line({
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json },
      });
    await scripted(
      ctx.dir,
      [
        `echo '{"type":"system","subtype":"init"}'`,
        `echo "$*" >&2`,
        line({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "narration" },
        }),
        line({
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tu_1",
            name: "mcp__lore__quest_create",
            input: {},
          },
        }),
        "sleep 1",
        piece("{title: Glow "),
        piece(ACCOUNT.slice(0, 9)),
        piece(ACCOUNT.slice(9)),
        "sleep 1",
        piece(" end"),
        `echo '{"type":"result","is_error":false,"result":"all done","num_turns":1}'`,
        "exit 0",
      ].join("\n"),
    );
    try {
      ctx.start();
      ctx.send(id, "job-run");
      await ctx.until(() => ctx.ack(id), 20_000);
      expect(ctx.ack(id)!.status).toBe("done");
      expect(ctx.logOf(id, "stderr")).toContain("--include-partial-messages");
      const out = ctx.logOf(id, "stdout");
      expect(out).not.toContain("narration");
      const events = out
        .trim()
        .split("\n")
        .map((it) => JSON.parse(it))
        .filter((it) => it.type === "stream_event");
      expect(events[0].event.content_block.name).toBe(
        "mcp__lore__quest_create",
      );
      expect(
        events
          .slice(1)
          .map((it) => it.event.delta.partial_json)
          .join(""),
      ).toBe("{title: Glow [redacted] end");
    } finally {
      await ctx.cleanup();
    }
  });

  it("puts what the job's commands say of themselves in its log, and does not take the job for idle meanwhile (#Q6542)", async () => {
    const id = "0193a9c2-6c55-7000-8000-000000006542";
    const ctx = await setup({ [id]: agent() });
    // Silent for 5 s, far past its idle window, while tests run detached.
    const guard = IdleGuard as unknown as { DEFAULT_IDLE_SECONDS: number };
    const idleSeconds = guard.DEFAULT_IDLE_SECONDS;
    guard.DEFAULT_IDLE_SECONDS = 2;
    await scripted(
      ctx.dir,
      `echo '{"type":"system","subtype":"init"}'
for i in 1 2 3 4 5; do
  echo '{"v":1,"run":"r1","kind":"tests","state":"running","folder":"","files":9,"filesDone":'$i',"filesFailed":0,"passed":'$i',"failed":0,"skipped":0}' >> "$ALEPHA_PROGRESS_FILE"
  sleep 1
done
echo '{"v":1,"run":"r1","kind":"failure","name":"adds","file":"a.spec.ts","message":"no","secret":"x"}' >> "$ALEPHA_PROGRESS_FILE"
echo 'not json' >> "$ALEPHA_PROGRESS_FILE"
echo '{"type":"result","is_error":false,"result":"all done","num_turns":2}'
exit 0`,
    );
    try {
      ctx.start();
      ctx.send(id, "job-run");
      await ctx.until(() => ctx.ack(id), 20_000);
      expect(ctx.ack(id)!.status).toBe("done");
      const lines = ctx
        .logOf(id, "stdout")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const progress = lines.filter((line) => line.type === "bay_progress");
      expect(progress[0]).toMatchObject({ run: "r1", kind: "tests" });
      expect(progress[0].at).toMatch(/^\d{4}-/);
      expect(progress.filter((line) => line.kind === "failure")).toEqual([
        {
          type: "bay_progress",
          at: expect.any(String),
          v: 1,
          run: "r1",
          kind: "failure",
          name: "adds",
          file: "a.spec.ts",
          message: "no",
        },
      ]);
      expect(ctx.logOf(id, "stderr")).not.toContain("poked");
    } finally {
      guard.DEFAULT_IDLE_SECONDS = idleSeconds;
      await ctx.cleanup();
    }
  });

  it("fails a chat whose ACP conversation it has no record of, resumes a recorded one, and starts any other run anew (#Q6326)", async () => {
    const copilot = (extra: Record<string, unknown>) =>
      agent({
        agent: "copilot",
        session: { id: CANCEL, resume: true },
        ...extra,
      });
    const ctx = await setup({
      [JOB]: copilot({ lane: "chat" }),
      [JOB2]: copilot({ session: { id: MESSAGE, resume: true } }),
      [JOB3]: copilot({
        lane: "chat",
        session: { id: MESSAGE, resume: true },
      }),
    });
    ctx.alepha.inject(AgentRunner).chatIdleMillis = 100;
    try {
      // Answers every request with the same session.
      await writeFile(
        join(ctx.dir, "bin", "copilot"),
        `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9"; exit 0; fi
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')
  echo "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":$id,\\"result\\":{\\"sessionId\\":\\"own-1\\",\\"stopReason\\":\\"end_turn\\",\\"agentCapabilities\\":{\\"loadSession\\":true,\\"mcpCapabilities\\":{\\"http\\":true}}}}"
done
`,
      );
      await chmod(join(ctx.dir, "bin", "copilot"), 0o755);
      ctx.start();
      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.ack(JOB), 20_000);
      expect(ctx.ack(JOB)!.status).toBe("failed");
      expect(ctx.ack(JOB)!.reason).toContain(
        "this bay has no record of the session to resume",
      );
      expect(ctx.logOf(JOB, "stdout")).not.toContain("session/new");

      ctx.send(JOB2, "job-run");
      await ctx.until(() => ctx.ack(JOB2), 20_000);
      expect(ctx.ack(JOB2)!.status).toBe("done");
      expect(ctx.logOf(JOB2, "stdout")).toContain("session/new");

      // The run above recorded its conversation: a chat resumes it.
      ctx.send(JOB3, "job-run");
      await ctx.until(() => ctx.ack(JOB3), 20_000);
      expect(ctx.ack(JOB3)!.status).toBe("done");
      expect(ctx.logOf(JOB3, "stdout")).toContain("session/load");
      expect(ctx.logOf(JOB3, "stdout")).not.toContain("session/new");
    } finally {
      await ctx.cleanup();
    }
  });

  it("leaves a turn that starts after the last one the time it takes (#Q5957)", async () => {
    const ctx = await setup({ [JOB]: agent() });
    try {
      await scripted(
        ctx.dir,
        `${EMPTY_TURN}
echo '{"type":"system","subtype":"init"}'
echo '{"type":"result","is_error":false,"num_turns":1,"result":"half"}'
echo '{"type":"system","subtype":"init"}'
sleep 2
echo '{"type":"result","is_error":false,"num_turns":3,"result":"all done"}'`,
      );
      ctx.alepha.inject(AgentRunner).finishGraceMillis = 700;
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB), 20_000);
      expect(ctx.ack(JOB)!.status).toBe("done");
      expect(ctx.results[JOB].result).toBe("all done");
    } finally {
      await ctx.cleanup();
    }
  });

  it("keeps the input open while the turn after the last background task works, and ends the job after it (#Q6055)", async () => {
    const ctx = await setup({ [JOB]: agent() });
    const tasks = (list: string) =>
      `echo '{"type":"system","subtype":"background_tasks_changed","tasks":[${list}]}'`;
    try {
      await scripted(
        ctx.dir,
        `echo '{"type":"system","subtype":"init"}'
${tasks("{}")}
echo '{"type":"result","is_error":false,"num_turns":1,"result":"waiting"}'
${tasks("")}
echo '{"type":"system","subtype":"init"}'
read -r poke || { echo '{"type":"result","is_error":false,"num_turns":1,"result":"input closed"}'; exit 0; }
echo '{"type":"result","is_error":false,"num_turns":3,"result":"read the poke"}'
read -r more || exit 0`,
      );
      ctx.alepha.inject(AgentRunner).settleMillis = 300;
      ctx.start();
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      ctx.send(JOB, "job-run");
      await ctx.until(
        () => ctx.logOf(JOB, "stdout").split("init").length > 2,
        20_000,
      );
      // Well past the wait: only the turn that started keeps it open.
      await Bun.sleep(1_000);
      ctx.send(MESSAGE, "job-message", {
        jobCommandId: JOB,
        message: "still there?",
      });
      await ctx.until(() => ctx.ack(JOB), 20_000);
      expect(ctx.ack(MESSAGE)!.status).toBe("done");
      expect(ctx.ack(JOB)!.status).toBe("done");
      expect(ctx.results[JOB].result).toBe("read the poke");
    } finally {
      await ctx.cleanup();
    }
  }, 60_000);

  it("ends a job whose last background task no turn follows (#Q6055)", async () => {
    const ctx = await setup({ [JOB]: agent() });
    try {
      await scripted(
        ctx.dir,
        `echo '{"type":"system","subtype":"init"}'
echo '{"type":"system","subtype":"background_tasks_changed","tasks":[{}]}'
echo '{"type":"result","is_error":false,"num_turns":1,"result":"all done"}'
echo '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
read -r more || exit 0`,
      );
      ctx.alepha.inject(AgentRunner).settleMillis = 300;
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB), 20_000);
      expect(ctx.ack(JOB)!.status).toBe("done");
      expect(ctx.results[JOB].result).toBe("all done");
    } finally {
      await ctx.cleanup();
    }
  }, 60_000);

  it("fails a job it stopped after a turn that said nothing (#Q5957)", async () => {
    const ctx = await setup({ [JOB]: agent() });
    try {
      await scripted(
        ctx.dir,
        `${EMPTY_TURN}
echo '{"type":"system","subtype":"init"}'
echo '{"type":"result","is_error":false,"num_turns":1,"result":""}'`,
      );
      ctx.alepha.inject(AgentRunner).finishGraceMillis = 200;
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB), 20_000);
      expect(ctx.ack(JOB)!.status).toBe("failed");
      expect(ctx.results[JOB].exitCode).toBe(1);
      expect(ctx.results[JOB].reason).toContain("its last turn said nothing");
    } finally {
      await ctx.cleanup();
    }
  });

  it("hands a run key to the agent as LORE_API_KEY with LORE_URL, scrubbed from its log", async () => {
    const runKey = `ak_lorerun_${"r".repeat(32)}`;
    const ctx = await setup({ [JOB]: agent({ runKey }) });
    try {
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual({ type: "ack", id: JOB, status: "done" });
      const stderr = ctx.logOf(JOB, "stderr");
      expect(stderr).toContain(`run key: [redacted] at ${ctx.loreUrl}`);
      expect(JSON.stringify(ctx.received)).not.toContain(runKey);
    } finally {
      await ctx.cleanup();
    }
  });

  it("runs an agent job, streams its log redacted, and uploads its outcome", async () => {
    const ctx = await setup({
      [JOB]: agent({
        agentAccount: { env: "CLAUDE_CODE_OAUTH_TOKEN", value: ACCOUNT },
      }),
    });
    try {
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual({ type: "ack", id: JOB, status: "done" });
      expect(ctx.results[JOB]).toEqual(
        expect.objectContaining({
          status: "done",
          exitCode: 0,
          result: "all done",
          // With the agent that ran and its account variable (#Q5135).
          totals: {
            turns: 2,
            inputTokens: 10,
            outputTokens: 5,
            agent: "claude",
            accountEnv: "CLAUDE_CODE_OAUTH_TOKEN",
          },
        }),
      );
      const stderr = ctx.logOf(JOB, "stderr");
      expect(stderr).toContain("env account: [redacted]");
      expect(stderr).toContain("key set: yes");
      expect(JSON.stringify(ctx.received)).not.toContain(ACCOUNT);
      expect(ctx.logOf(JOB, "stdout")).toContain('"result":"all done"');
      // What this host can run is in Lore's inventory and in state.json.
      await ctx.until(() => ctx.received.some((f) => f.type === "inventory"));
      const inventory = ctx.received.find((f) => f.type === "inventory");
      expect(inventory?.data?.runners?.tools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "claude", signedIn: true }),
        ]),
      );
      // No CLI this host happens to have was probed (#Q6051).
      expect(
        inventory?.data?.runners?.tools
          .filter((tool: { found: boolean }) => tool.found)
          .map((tool: { name: string }) => tool.name),
      ).toEqual(["claude", "git"]);
      await ctx.until(
        () => ctx.alepha.inject(StateStore).current.runners?.probedAt,
      );
      // The spool is gone once all of it reached Lore.
      expect(await readdir(join(ctx.paths.dataDir, "jobs"))).toEqual([]);

      // A redelivery gets the same ack, and runs nothing again.
      const acks = ctx.received.filter(
        (f) => f.type === "ack" && f.id === JOB,
      ).length;
      ctx.send(JOB, "job-run");
      await ctx.until(
        () =>
          ctx.received.filter((f) => f.type === "ack" && f.id === JOB).length >
          acks,
      );
      expect(
        ctx.received.filter(
          (f) => f.type === "ack" && f.id === JOB && f.step === "pulling",
        ),
      ).toHaveLength(1);
      expect(
        ctx.received.findLast((f) => f.type === "ack" && f.id === JOB),
      ).toEqual(ctx.ack(JOB));
    } finally {
      await ctx.cleanup();
    }
  }, 60_000);

  it("cancels a running job by its process group, refuses a third reader past the limit, and writes a message", async () => {
    const ctx = await setup({
      [JOB]: agent({ prompt: "sleep-forever" }),
      [JOB2]: agent({ workspace: "w2", prompt: "sleep-forever" }),
    });
    try {
      ctx.start();
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      await ctx.alepha
        .inject(ConfigStore)
        .set(ctx.paths.config, "runners:concurrency:read", 1);
      await ctx.alepha.inject(ConfigStore).reload();
      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.runners.runningIds().includes(JOB));
      ctx.send(JOB2, "job-run");
      await ctx.until(() => ctx.ack(JOB2));
      expect(ctx.ack(JOB2)).toEqual(
        expect.objectContaining({ status: "failed", step: "busy" }),
      );

      await ctx.until(() => ctx.logOf(JOB, "stdout").includes("init"));
      ctx.send(MESSAGE, "job-message", {
        jobCommandId: JOB,
        message: "are you there?",
      });
      await ctx.until(() => ctx.ack(MESSAGE));
      expect(ctx.ack(MESSAGE)).toEqual(
        expect.objectContaining({ status: "done" }),
      );

      ctx.send(CANCEL, "job-cancel", { jobCommandId: JOB });
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual(
        expect.objectContaining({ status: "failed", step: "cancelled" }),
      );
      expect(ctx.results[JOB].status).toBe("cancelled");
      // The sleep the agent started went with its group.
      const left = execFileSync("ps", ["-ax", "-o", "command"]).toString();
      expect(left).not.toContain("sleep 600");
    } finally {
      await ctx.cleanup();
    }
  });

  it("holds an upgrade with a job changing code, never with one that reads, and refuses a write job during a handoff (#Q5301)", async () => {
    const ctx = await setup({
      [JOB]: agent({ prompt: "sleep-forever", lane: "write" }),
      [JOB2]: agent({ workspace: "w2", prompt: "sleep-forever" }),
      [JOB3]: agent({
        workspace: "w3",
        prompt: "sleep-forever",
        lane: "write",
      }),
    });
    try {
      const ledger = ctx.alepha.inject(Ledger);
      ctx.start();
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      ctx.send(JOB2, "job-run");
      await ctx.until(() => ctx.runners.runningIds().includes(JOB2));
      expect(ledger.running()).toEqual([]);

      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.runners.runningIds().includes(JOB));
      expect(ledger.running()).toEqual([`job ${JOB}`]);
      expect(() => ledger.freeze()).toThrow(LedgerBusy);

      ctx.send(CANCEL, "job-cancel", { jobCommandId: JOB });
      await ctx.until(() => ctx.ack(JOB));
      expect(ledger.running()).toEqual([]);

      // A handoff under way: a write job is refused busy, to come back.
      ledger.freeze();
      try {
        ctx.send(JOB3, "job-run");
        await ctx.until(() =>
          ctx.received.some(
            (f) =>
              f.type === "ack" &&
              f.id === JOB3 &&
              f.status === "failed" &&
              f.step === "busy",
          ),
        );
      } finally {
        ledger.unfreeze();
      }
      expect(ctx.runners.runningIds()).toEqual([JOB2]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("gives each job a temp folder of its own under the jobs base, removed however the job ends (#Q6209)", async () => {
    const ctx = await setup({
      [JOB]: agent(),
      [JOB2]: agent({ workspace: "w2", prompt: "sleep-forever" }),
      [JOB3]: agent({ workspace: "w3", prompt: "sleep-forever" }),
    });
    const root = join(ctx.dir, "jobs", JobTemps.DIR);
    const tempOf = (id: string) =>
      /^temp: (\S+) (\S+) (\S+)$/m.exec(ctx.logOf(id, "stderr"))?.slice(1);
    try {
      ctx.start();
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      // Two at once: one is cancelled, the other runs past its deadline.
      ctx.send(JOB2, "job-run");
      ctx.send(JOB3, "job-run");
      await ctx.until(() => tempOf(JOB2) && tempOf(JOB3));
      const [cancelled] = tempOf(JOB2)!;
      const [late] = tempOf(JOB3)!;
      expect(tempOf(JOB2)).toEqual([cancelled, cancelled, cancelled]);
      expect(cancelled).toStartWith(`${root}/`);
      expect(late).toStartWith(`${root}/`);
      expect(late).not.toBe(cancelled);
      expect(existsSync(cancelled!)).toBe(true);
      ctx.send(CANCEL, "job-cancel", { jobCommandId: JOB2 });
      await ctx.until(() => ctx.ack(JOB2) && !existsSync(cancelled!));
      expect(existsSync(late!)).toBe(true);
      const running = (
        ctx.runners as unknown as {
          running: Map<string, { controller: AbortController }>;
        }
      ).running;
      running.get(JOB3)!.controller.abort("timeout");
      await ctx.until(() => ctx.ack(JOB3) && !existsSync(late!));
      expect(ctx.results[JOB3].status).toBe("timed_out");

      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual(expect.objectContaining({ status: "done" }));
      await ctx.until(() => !existsSync(tempOf(JOB)![0]!));
      expect(readdirSync(root)).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("removes at start the temp folders its last run left, and no other Bay's (#Q6209)", async () => {
    const ctx = await setup({});
    try {
      const user = await ctx.alepha.inject(ProcessRunner).jobsUser();
      const temps = ctx.alepha.inject(JobTemps);
      temps.setup("/another/bay");
      const other = await temps.create(user, JOB);
      temps.setup(ctx.paths.dataDir);
      const left = await temps.create(user, JOB);
      await writeFile(join(left.dir, "file"), "left");
      // A new process knows of no running job.
      (temps as unknown as { live: Set<string> }).live.clear();
      ctx.start();
      await ctx.until(() => !existsSync(left.dir));
      expect(existsSync(other.dir)).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  it("puts the temp folder over the job's /tmp before it drops root, and never runs the job on a mount that is not the jobs user's (#Q6209)", async () => {
    const dir = realpathSync(await mkdtemp(join(tmpdir(), "bay-tmp-")));
    try {
      // Stand-ins for the tools only root may use: the real mount runs in
      // runners-root.spec.ts.
      const tool = async (name: string, body: string) => {
        await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
        await chmod(join(dir, name), 0o755);
      };
      await tool(
        "unshare",
        'while [ "$1" != -- ]; do shift; done; shift; exec "$@"',
      );
      await tool("mount", `echo "$@" > ${dir}/mounted`);
      await tool("stat", "echo 1234");
      await tool(
        "setpriv",
        'while [ "$1" != -- ]; do shift; done; shift; exec "$@"',
      );
      class RootRunner extends ProcessRunner {
        public override selfUid = 0;
        protected override systemTool(name: string) {
          return join(dir, name);
        }
        protected override setpriv() {
          return join(dir, "setpriv");
        }
        public override pathDirs() {
          return ["/usr/bin", "/bin"];
        }
      }
      const alepha = Alepha.create()
        .with({ provide: ProcessRunner, use: RootRunner })
        .with(AlephaServerLinksClient)
        .with(AlephaBay);
      const runner = alepha.inject(ProcessRunner);
      runner.jobsBase = "/srv/bay-jobs";
      const user = {
        name: "agent",
        uid: 1234,
        gid: 1234,
        home: "/home/agent",
        asSelf: false,
      };
      if (process.platform === "linux") {
        expect(await runner.privateTmpRefusal(user, dir)).toBeUndefined();
        expect(
          await runner.privateTmpRefusal({ ...user, home: "/tmp/agent" }, dir),
        ).toContain("/tmp/agent");
      }
      const run = (uid: number) =>
        runner.run(
          { ...user, uid },
          "/bin/sh",
          ["-c", 'echo "$TMPDIR|$1"', "sh", "a b"],
          {
            cwd: dir,
            env: {},
            temp: { dir: join(dir, "own"), overTmp: true },
          },
        );
      expect(await run(1234)).toEqual(
        expect.objectContaining({
          code: 0,
          stdout: `${join(dir, "own")}|a b\n`,
        }),
      );
      expect(await readFile(join(dir, "mounted"), "utf8")).toBe(
        `--bind ${join(dir, "own")} /tmp\n`,
      );
      const refused = await run(4321);
      expect(refused.code).toBe(97);
      expect(refused.stdout).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports a job a restart killed as failed, its log first", async () => {
    const ctx = await setup({});
    try {
      const spool = new JobLog(JOB, JobLog.dir(ctx.paths.dataDir, JOB));
      spool.write("stdout", "half a run\n");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB));
      // Lost, never cancelled (#Q5216): no person stopped it.
      expect(ctx.ack(JOB)).toEqual(
        expect.objectContaining({
          status: "failed",
          step: "lost",
          reason: Runners.LOST_JOB_REASON,
        }),
      );
      expect(Runners.LOST_JOB_REASON).toStartWith("lost: ");
      expect(ctx.logOf(JOB, "stdout")).toBe("half a run\n");
      const ackAt = ctx.received.findIndex(
        (f) => f.type === "ack" && f.id === JOB,
      );
      const logAt = ctx.received.findIndex(
        (f) => f.type === "log" && f.id === JOB,
      );
      expect(logAt).toBeLessThan(ackAt);
    } finally {
      await ctx.cleanup();
    }
  });

  it("fails a job the kernel killed over its memory cap, saying so (#Q5210)", async () => {
    const ctx = await setup({ [JOB]: agent() });
    try {
      // The job's cgroup, as JobCgroups makes it on a delegated host; the
      // kernel's OOM kill is what its memory.events then reads.
      const dir = join(ctx.dir, "cgroup-job");
      await mkdir(dir);
      let removed = false;
      ctx.alepha.inject(JobCgroups).create = () => ({
        dir,
        limit: 2 * 1024 ** 3,
        oomKilled: () => true,
        sample: () => {},
        largest: () => ({
          pid: 77,
          command: "node tsc --noEmit",
          rss: 1.5 * 1024 ** 3,
          total: 2 * 1024 ** 3,
        }),
        peak: () => 2 * 1024 ** 3,
        remove: async () => {
          removed = true;
        },
      });
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual(
        expect.objectContaining({
          status: "failed",
          reason: expect.stringContaining(
            "went over its memory cap of 2 GB (runners:memoryMax) and the kernel killed it (peak 2 GB; largest process node tsc --noEmit (pid 77, 1.5 GB of the job's 2 GB))",
          ),
          // Structured beside the reason (#Q5280): Lore never parses it.
          killedBy: "memory",
        }),
      );
      expect(ctx.results[JOB]).toEqual(
        expect.objectContaining({ status: "failed", killedBy: "memory" }),
      );
      expect(removed).toBe(true);
      expect(await Bun.file(join(dir, "cgroup.procs")).text()).toBe("0\n");
      expect(ctx.logOf(JOB, "stderr")).toContain(
        "memory cap 2 GB (runners:memoryMax)",
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("reports a job lost to a stop the oom-kill way, SIGTERM then SIGKILL, as failed on the next start (#Q5211)", async () => {
    const ctx = await setup({ [JOB]: agent({ prompt: "sleep-forever" }) });
    // The real CLI in its own process, as systemd runs it, on this config.
    const home = join(ctx.dir, "home");
    await mkdir(join(home, "config"), { recursive: true });
    await copyFile(ctx.paths.config, join(home, "config", "config.json"));
    const bay = () =>
      Bun.spawn(
        [process.execPath, FIXTURE, "start", "--user", "--foreground"],
        {
          env: { ...process.env, BAY_HOME: home, FIXTURE_LIMIT_TOOLS: "1" },
          stdout: "ignore",
          stderr: "inherit",
        },
      );
    let second: ReturnType<typeof Bun.spawn> | undefined;
    const first = bay();
    try {
      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.logOf(JOB, "stdout").includes("init"));
      // systemd's oom-kill stop: SIGTERM to Bay, then SIGKILL to what is
      // left of the unit before Bay has finished stopping.
      first.kill("SIGTERM");
      await Bun.sleep(300);
      first.kill("SIGKILL");
      await first.exited;
      // Nothing was reported on the way down: no ack a closing link loses.
      expect(ctx.ack(JOB)).toBeUndefined();

      second = bay();
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual(
        expect.objectContaining({
          status: "failed",
          reason: Runners.LOST_JOB_REASON,
        }),
      );
      expect(ctx.logOf(JOB, "stderr")).toContain(Runners.LOST_JOB_REASON);
    } finally {
      first.kill("SIGKILL");
      second?.kill("SIGTERM");
      await second?.exited;
      await ctx.cleanup();
    }
  });

  it("reports a job Bay stopped under as failed on the next start, never cancelled (#Q5211)", async () => {
    const ctx = await setup({ [JOB]: agent({ prompt: "sleep-forever" }) });
    try {
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.runners.runningIds().includes(JOB));
      // The stop resolves once the job's note is in its spool (#Q5220).
      await ctx.alepha.inject(BayDaemon).stop();
      expect(ctx.ack(JOB)).toBeUndefined();
      // The spool is kept, with no outcome: what the next start reports.
      const spool = new JobLog(JOB, JobLog.dir(ctx.paths.dataDir, JOB));
      expect(spool.stderrTail(400)).toContain(Runners.STOPPED_JOB_NOTE);
      expect(ctx.runners.recordLostJobs()).toEqual([JOB]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("starts when a lost job cannot be recorded, and still reports it (#Q6927)", async () => {
    const ctx = await setup({});
    try {
      await mkdir(JobLog.dir(ctx.paths.dataDir, JOB), { recursive: true });
      const runners = join(ctx.paths.dataDir, "runners");
      await mkdir(runners, { recursive: true });
      await rm(join(runners, "outcomes"), { recursive: true, force: true });
      // A file where the folder goes: no outcome can be written.
      await writeFile(join(runners, "outcomes"), "");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual(
        expect.objectContaining({
          status: "failed",
          reason: Runners.LOST_JOB_REASON,
        }),
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("reports a job it runs no record of as lost, not cancelled, when Lore cancels it (#Q5216)", async () => {
    const ctx = await setup({});
    try {
      ctx.start();
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      ctx.send(CANCEL, "job-cancel", { jobCommandId: JOB });
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual({
        type: "ack",
        id: JOB,
        status: "failed",
        step: "lost",
        reason: Runners.UNKNOWN_JOB_REASON,
      });
    } finally {
      await ctx.cleanup();
    }
  });

  it("refuses a job busy while a restart or an upgrade closed it, and runs one again once reopened (#Q5290)", async () => {
    const ctx = await setup({
      [JOB]: agent(),
      [JOB2]: agent({ workspace: "w2", prompt: "sleep-forever" }),
    });
    try {
      ctx.start();
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      ctx.runners.close("this bay is restarting");
      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)).toEqual({
        type: "ack",
        id: JOB,
        status: "failed",
        step: "busy",
        reason: "this bay is restarting",
      });
      expect(ctx.results[JOB]).toBeUndefined();

      // A second closer: reopening the first leaves it closed.
      ctx.runners.close("this bay is upgrading");
      ctx.runners.reopen("this bay is restarting");
      expect(ctx.runners.closedFor).toBe("this bay is upgrading");
      ctx.runners.reopen("this bay is upgrading");
      ctx.send(JOB2, "job-run");
      await ctx.until(() => ctx.runners.activeIds().includes(JOB2));
      await ctx.until(() => ctx.runners.runningIds().includes(JOB2));
    } finally {
      await ctx.cleanup();
    }
  });

  it("refuses a job while runners is off", async () => {
    const ctx = await setup({ [JOB]: agent() });
    try {
      await ctx.alepha
        .inject(ConfigStore)
        .set(ctx.paths.config, "runners:enabled", false);
      ctx.send(JOB, "job-run");
      ctx.start();
      await ctx.until(() => ctx.ack(JOB));
      expect(ctx.ack(JOB)?.reason).toContain("runners:enabled is off");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe.skipIf(asRoot)("workspaces", () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.app",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.app",
      },
    })
      .toString()
      .trim();

  async function repo(specs: Record<string, Record<string, unknown>> = {}) {
    const ctx = await setup(specs);
    const origin = join(ctx.dir, "origin.git");
    const seed = join(ctx.dir, "seed");
    execFileSync("git", ["init", "--bare", "--quiet", "-b", "main", origin]);
    execFileSync("git", ["init", "--quiet", "-b", "main", seed]);
    await writeFile(join(seed, "README.md"), "hello\n");
    git(seed, "add", ".");
    git(seed, "commit", "--quiet", "-m", "first");
    git(seed, "push", "--quiet", origin, "main");
    const workspaces = ctx.alepha.inject(Workspaces);
    const user = await ctx.alepha.inject(ProcessRunner).jobsUser();
    const log = new JobLog(JOB, join(ctx.dir, "log"));
    return { ...ctx, origin, workspaces, user, log };
  }

  it("shares a read-only tree between readers, kept while a workspace points at it", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const spec = {
        ...agent(),
        source: { mode: "read", repository: ctx.origin },
      } as JobSpec;
      const first = await ctx.workspaces.prepare(
        { user: ctx.user },
        spec,
        ctx.log,
      );
      const second = await ctx.workspaces.prepare(
        { user: ctx.user },
        { ...spec },
        ctx.log,
      );
      expect(first.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(first.ref).toBe("main");
      expect(await Bun.file(join(first.dir, "src", "README.md")).text()).toBe(
        "hello\n",
      );
      expect(() =>
        execFileSync(
          "sh",
          ["-c", `echo x > ${join(first.dir, "src", "README.md")}`],
          {
            stdio: "ignore",
          },
        ),
      ).toThrow();
      await first.release();
      await second.release();
      const kinds = ctx.workspaces
        .list(ctx.user)
        .map((w) => w.kind)
        .sort();
      expect(kinds).toEqual(["mirror", "tree", "workspace"]);

      // Narrowing the same workspace to no-source unlinks the stale ./src symlink (#Q5416).
      const noSource = await ctx.workspaces.prepare(
        { user: ctx.user },
        { ...agent() } as JobSpec,
        ctx.log,
      );
      expect(noSource.commit).toBeUndefined();
      expect(noSource.ref).toBeUndefined();
      expect(
        await Bun.file(join(noSource.dir, "src", "README.md")).exists(),
      ).toBe(false);
      await noSource.release();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("runs lore.json's setup from the spec: a write worktree every time, a read tree once before it is read-only, a failure fails the job (#Q5851)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      // A read job: setup runs in the tree before chmod, once per commit.
      const read = {
        ...agent(),
        workspace: "reader",
        source: {
          mode: "read",
          repository: ctx.origin,
          setup: "echo installed >> setup.log",
        },
      } as JobSpec;
      const first = await ctx.workspaces.prepare(
        { user: ctx.user },
        read,
        ctx.log,
      );
      const second = await ctx.workspaces.prepare(
        { user: ctx.user },
        { ...read, workspace: "reader-2" } as JobSpec,
        ctx.log,
      );
      expect(await Bun.file(join(first.dir, "src", "setup.log")).text()).toBe(
        "installed\n",
      );
      expect(() =>
        execFileSync("sh", ["-c", `echo x > ${join(first.dir, "src", "x")}`], {
          stdio: "ignore",
        }),
      ).toThrow();
      await first.release();
      await second.release();

      // A write job: setup runs in the worktree every time.
      const write = {
        ...agent(),
        workspace: "writer",
        source: {
          mode: "write",
          repository: ctx.origin,
          branch: "feat/setup",
          setup: "echo installed >> setup.log",
        },
      } as JobSpec;
      const worktree = await ctx.workspaces.prepare(
        { user: ctx.user },
        write,
        ctx.log,
      );
      expect(await Bun.file(join(worktree.dir, "setup.log")).text()).toBe(
        "installed\n",
      );
      await rm(join(worktree.dir, "setup.log"));
      await worktree.release();

      // A failing setup fails the preparation with its output, and leaves
      // no read tree behind.
      const seed = join(ctx.dir, "seed");
      git(seed, "commit", "--allow-empty", "--quiet", "-m", "second");
      git(seed, "push", "--quiet", ctx.origin, "main");
      const failing = {
        ...agent(),
        workspace: "broken",
        source: {
          mode: "read",
          repository: ctx.origin,
          ref: git(seed, "rev-parse", "HEAD"),
          setup: "echo boom >&2; exit 3",
        },
      } as JobSpec;
      await expect(
        ctx.workspaces.prepare({ user: ctx.user }, failing, ctx.log),
      ).rejects.toThrow(/setup exited with status 3: boom/);
      const trees = ctx.workspaces
        .list(ctx.user)
        .filter((w) => w.kind === "tree");
      expect(trees).toHaveLength(1);
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("writes what a setup prints to the job's stderr, its stdout holding only the agent's events (#Q6442)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const specs: Record<string, Record<string, unknown>> = {};
    const ctx = await repo(specs);
    try {
      const source = {
        mode: "write",
        repository: ctx.origin,
        branch: "feat/setup",
        setup: "echo installing packages; echo one warning >&2",
      };
      const mcpUrl = `${ctx.loreUrl}/mcp`;
      specs[JOB] = agent({ mcpUrl, source });
      // A setup that prints no newline at its end: Bay's next line still
      // starts one of its own.
      specs[JOB2] = agent({
        mcpUrl,
        workspace: "w2",
        source: { ...source, branch: "feat/bare", setup: "printf installed" },
      });
      ctx.start();
      for (const id of [JOB, JOB2]) {
        ctx.send(id, "job-run");
        await ctx.until(() => ctx.ack(id));
        expect(ctx.ack(id)).toMatchObject({ status: "done" });
        const events = ctx.logOf(id, "stdout").trim().split("\n");
        expect(events.map((line) => JSON.parse(line).type)).toContain("result");
      }
      const stderr = ctx.logOf(JOB, "stderr").split("\n");
      expect(stderr).toContain("installing packages");
      expect(stderr).toContain("one warning");
      expect(ctx.logOf(JOB2, "stderr")).toMatch(
        /^installed\nbay: \S+ setup done$/m,
      );
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("leaves what a setup printed out of the reason of an agent that fails (#Q6442)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const specs: Record<string, Record<string, unknown>> = {};
    const ctx = await repo(specs);
    try {
      await writeFile(
        join(ctx.dir, "bin", "claude"),
        `#!/bin/sh
if [ "$1" = "auth" ]; then echo '{"loggedIn":true}'; exit 0; fi
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi
echo "the agent's own error" >&2
exit 3
`,
      );
      specs[JOB] = agent({
        mcpUrl: `${ctx.loreUrl}/mcp`,
        source: {
          mode: "write",
          repository: ctx.origin,
          branch: "feat/setup",
          setup: "echo installing packages; echo one warning >&2",
        },
      });
      ctx.start();
      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.ack(JOB));
      const reason = ctx.ack(JOB)?.reason;
      expect(reason).toContain("the agent exited with status 3");
      expect(reason).toContain("the agent's own error");
      expect(reason).not.toContain("installing packages");
      expect(reason).not.toContain("one warning");
      expect(ctx.logOf(JOB, "stderr")).toContain("installing packages");
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("keeps a worktree with unpushed work, refuses to run over it, and removes a delivered one", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const spec = () =>
        ({
          ...agent(),
          source: {
            mode: "write",
            repository: ctx.origin,
            branch: "fix/login",
          },
        }) as JobSpec;
      const job = await ctx.workspaces.prepare(
        { user: ctx.user },
        spec(),
        ctx.log,
      );
      expect(
        await failure(
          ctx.workspaces.prepare({ user: ctx.user }, spec(), ctx.log),
        ),
      ).toBeInstanceOf(BusyError);
      await writeFile(join(job.dir, "fix.txt"), "fixed\n");
      git(job.dir, "add", ".");
      git(job.dir, "commit", "--quiet", "-m", "fix");
      expect(await job.release()).toBe("kept acme/w1, 1 unpushed commit(s)");
      expect(
        ctx.workspaces.list(ctx.user).find((w) => w.name === "w1")?.kind,
      ).toBe("kept");
      expect(
        (
          await failure(
            ctx.workspaces.prepare({ user: ctx.user }, spec(), ctx.log),
          )
        ).message,
      ).toMatch(/kept with work not pushed/);

      // A resumed job runs in it as it was left, and pushing delivers it.
      const resumed = await ctx.workspaces.prepare(
        { user: ctx.user },
        { ...spec(), source: { ...spec().source!, resume: true } },
        ctx.log,
      );
      git(resumed.dir, "push", "--quiet", "origin", "fix/login");
      expect(await resumed.release()).toBeUndefined();
      expect(ctx.workspaces.list(ctx.user).some((w) => w.name === "w1")).toBe(
        false,
      );

      // The next job continues the pushed branch.
      const next = await ctx.workspaces.prepare(
        { user: ctx.user },
        spec(),
        ctx.log,
      );
      expect(await Bun.file(join(next.dir, "fix.txt")).text()).toBe("fixed\n");
      await next.release();
      expect(await ctx.workspaces.remove(ctx.user, "acme")).toBe(0);
      expect(ctx.workspaces.list(ctx.user)).toEqual([]);
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("runs a landing after one that kept lore/land with unpushed work, resuming it rather than refusing (#Q5745)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      // How Lore dispatches every landing run: `land`, on lore/land, resumed.
      const landing = () =>
        ({
          ...agent({ workspace: "land" }),
          source: {
            mode: "write",
            repository: ctx.origin,
            branch: "lore/land",
            resume: true,
          },
        }) as JobSpec;
      // The first run, with nothing kept, starts a fresh worktree, stacks a
      // commit, leaves a change uncommitted and ends before pushing.
      const first = await ctx.workspaces.prepare(
        { user: ctx.user },
        landing(),
        ctx.log,
      );
      await writeFile(join(first.dir, "stacked.txt"), "stale\n");
      git(first.dir, "add", ".");
      git(first.dir, "commit", "--quiet", "-m", "stacked");
      await writeFile(join(first.dir, "README.md"), "half-resolved\n");
      expect(await first.release()).toBe(
        "kept acme/land, 1 unpushed commit(s) and 1 uncommitted change(s)",
      );

      // The second run is handed the kept worktree, resets it to the base
      // as the landing prompt says, and lands.
      const second = await ctx.workspaces.prepare(
        { user: ctx.user },
        landing(),
        ctx.log,
      );
      expect(second.dir).toBe(first.dir);
      git(second.dir, "fetch", "--quiet", "origin");
      git(second.dir, "reset", "--quiet", "--hard", "origin/main");
      git(second.dir, "clean", "-fdq");
      expect(await Bun.file(join(second.dir, "stacked.txt")).exists()).toBe(
        false,
      );
      await writeFile(join(second.dir, "landed.txt"), "landed\n");
      git(second.dir, "add", ".");
      git(second.dir, "commit", "--quiet", "-m", "landed");
      git(second.dir, "push", "--quiet", "origin", "lore/land:main");
      git(second.dir, "push", "--quiet", "origin", "lore/land");
      expect(await second.release()).toBeUndefined();
      expect(ctx.workspaces.list(ctx.user).some((w) => w.name === "land")).toBe(
        false,
      );
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("empties a disposable landing workspace kept in a detached HEAD instead of refusing it, and still refuses any other (#Q5748)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const landing = (disposable: boolean) =>
        ({
          ...agent({ workspace: "land" }),
          source: {
            mode: "write",
            repository: ctx.origin,
            branch: "lore/land",
            resume: true,
            ...(disposable ? { disposable: true } : {}),
          },
        }) as JobSpec;
      // A landing run killed mid-rebase: HEAD detached, a commit unpushed.
      const first = await ctx.workspaces.prepare(
        { user: ctx.user },
        landing(true),
        ctx.log,
      );
      await writeFile(join(first.dir, "stacked.txt"), "stale\n");
      git(first.dir, "add", ".");
      git(first.dir, "commit", "--quiet", "-m", "stacked");
      git(first.dir, "checkout", "--quiet", "--detach");
      expect(await first.release()).toMatch(/^kept acme\/land/);

      // Without the flag, the kept worktree cannot be resumed and is refused.
      expect(
        (
          await failure(
            ctx.workspaces.prepare({ user: ctx.user }, landing(false), ctx.log),
          )
        ).message,
      ).toMatch(/kept with work not pushed/);

      // With it, the workspace is emptied and the run starts from the base.
      const second = await ctx.workspaces.prepare(
        { user: ctx.user },
        landing(true),
        ctx.log,
      );
      expect(git(second.dir, "symbolic-ref", "--short", "HEAD").trim()).toBe(
        "lore/land",
      );
      expect(await Bun.file(join(second.dir, "stacked.txt")).exists()).toBe(
        false,
      );
      expect(await second.release()).toBeUndefined();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("gives a read job with a setup a tree where it ran, whoever read the commit first (#Q6074)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const read = (workspace: string, setup?: string) =>
        ctx.workspaces.prepare(
          { user: ctx.user },
          {
            ...agent({ workspace }),
            source: {
              mode: "read",
              repository: ctx.origin,
              ...(setup ? { setup } : {}),
            },
          } as JobSpec,
          ctx.log,
        );
      const installed = (dir: string) =>
        Bun.file(join(dir, "src", "setup.log"));
      const trees = () =>
        ctx.workspaces.list(ctx.user).filter((w) => w.kind === "tree");

      const chat = await read("chat-0193a9c2");
      const chatTree = await realpath(join(chat.dir, "src"));
      const job = await read("job-aaaa1111", "echo one >> setup.log");
      const same = await read("job-bbbb2222", "echo one >> setup.log");
      const other = await read("job-cccc3333", "echo two >> setup.log");

      // Once per setup, shared by the jobs that ask for the same.
      expect(await installed(job.dir).text()).toBe("one\n");
      expect(await realpath(join(same.dir, "src"))).toBe(
        await realpath(join(job.dir, "src")),
      );
      expect(await installed(other.dir).text()).toBe("two\n");
      // The chat still reads its own tree, as it was.
      expect(await realpath(join(chat.dir, "src"))).toBe(chatTree);
      expect(await installed(chat.dir).exists()).toBe(false);
      expect(job.commit).toBe(chat.commit!);

      // Every tree is listed, and one held is not removed.
      expect(trees()).toHaveLength(3);
      expect(
        await ctx.workspaces.cleanTrees({ user: ctx.user }, "acme"),
      ).toEqual([]);
      await job.release();
      expect(trees()).toHaveLength(3);
      await same.release();
      await other.release();
      expect(trees().map((w) => w.name)).toEqual([`.trees/${chat.commit}`]);
      await chat.release();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("prepares again a tree whose setup never ended (#Q6074)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const read = (workspace: string) =>
        ctx.workspaces.prepare(
          { user: ctx.user },
          {
            ...agent({ workspace }),
            source: {
              mode: "read",
              repository: ctx.origin,
              setup: "echo installed >> setup.log",
            },
          } as JobSpec,
          ctx.log,
        );
      // A named workspace keeps its tree once released.
      const first = await read("reader");
      const tree = await realpath(join(first.dir, "src"));
      await first.release();
      // As a Bay stopped during the setup leaves it.
      execFileSync("chmod", ["-R", "u+w", tree]);
      await rm(join(tree, "setup.log"));

      const second = await read("reader");
      expect(await realpath(join(second.dir, "src"))).toBe(tree);
      expect(await Bun.file(join(tree, "setup.log")).text()).toBe(
        "installed\n",
      );
      await second.release();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("removes finished one-shot job-* read workspaces and reaps unreferenced .trees snapshots (#Q5425)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const oneShot = await ctx.workspaces.prepare(
        { user: ctx.user },
        {
          ...agent({ workspace: "job-1234abcd" }),
          source: { mode: "read", repository: ctx.origin },
        } as JobSpec,
        ctx.log,
      );
      expect(
        ctx.workspaces
          .list(ctx.user)
          .map((w) => w.kind)
          .sort(),
      ).toEqual(["mirror", "tree", "workspace"]);

      await oneShot.release();
      // The one-shot job-* dir is gone and cleanTrees reaped its .trees/<sha>.
      expect(ctx.workspaces.list(ctx.user).map((w) => w.kind)).toEqual([
        "mirror",
      ]);

      // An idle chat-* workspace keeps its tree warm within idleTimeout,
      // and releases its hold once past idleTimeout.
      const chat = await ctx.workspaces.prepare(
        { user: ctx.user },
        {
          ...agent({ workspace: "chat-0193a9c2" }),
          source: { mode: "read", repository: ctx.origin },
        } as JobSpec,
        ctx.log,
      );
      await chat.release();
      expect(
        ctx.workspaces
          .list(ctx.user)
          .map((w) => w.kind)
          .sort(),
      ).toEqual(["mirror", "tree", "workspace"]);

      const reaped = await ctx.workspaces.cleanTrees(
        { user: ctx.user },
        "acme",
        { now: Date.now() + 60 * 60_000 },
      );
      expect(reaped).toHaveLength(1);
      expect(
        ctx.workspaces
          .list(ctx.user)
          .map((w) => w.kind)
          .sort(),
      ).toEqual(["mirror", "workspace"]);
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("removes a write worktree when the agent renamed the branch and pushed to origin (#Q5425)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      // Case 1: agent cuts a new branch and pushes it without pushing the prepared branch.
      const first = await ctx.workspaces.prepare(
        { user: ctx.user },
        {
          ...agent({ workspace: "job-aaaa1111" }),
          source: {
            mode: "write",
            repository: ctx.origin,
            branch: "lore/job-aaaa1111",
          },
        } as JobSpec,
        ctx.log,
      );
      git(first.dir, "checkout", "-b", "q99-renamed");
      await writeFile(join(first.dir, "a.txt"), "one\n");
      git(first.dir, "add", ".");
      git(first.dir, "commit", "--quiet", "-m", "one");
      git(first.dir, "push", "--quiet", "origin", "q99-renamed");
      expect(await first.release()).toBeUndefined();
      expect(
        ctx.workspaces.list(ctx.user).some((w) => w.name === "job-aaaa1111"),
      ).toBe(false);

      // Case 2: original branch already exists on origin, then agent switches branch and pushes the renamed one.
      const second = await ctx.workspaces.prepare(
        { user: ctx.user },
        {
          ...agent({ workspace: "job-bbbb2222" }),
          source: {
            mode: "write",
            repository: ctx.origin,
            branch: "lore/job-bbbb2222",
          },
        } as JobSpec,
        ctx.log,
      );
      git(second.dir, "push", "--quiet", "origin", "lore/job-bbbb2222");
      git(second.dir, "checkout", "-b", "q100-diverged");
      await writeFile(join(second.dir, "b.txt"), "two\n");
      git(second.dir, "add", ".");
      git(second.dir, "commit", "--quiet", "-m", "two");
      git(second.dir, "push", "--quiet", "origin", "q100-diverged");
      expect(await second.release()).toBeUndefined();
      expect(
        ctx.workspaces.list(ctx.user).some((w) => w.name === "job-bbbb2222"),
      ).toBe(false);
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("garbage-collects stale kept job-* worktrees (merged or past TTL) while keeping active, recent unmerged, and named ones (#Q5425)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const writeSpec = (workspace: string, branch: string) =>
        ({
          ...agent({ workspace }),
          source: { mode: "write", repository: ctx.origin, branch },
        }) as JobSpec;

      // 1. Merged job-* worktree kept only because of an untracked artifact.
      const merged = await ctx.workspaces.prepare(
        { user: ctx.user },
        writeSpec("job-merged01", "lore/job-merged01"),
        ctx.log,
      );
      await writeFile(join(merged.dir, "merged.txt"), "ok\n");
      git(merged.dir, "add", "merged.txt");
      git(merged.dir, "commit", "--quiet", "-m", "merged work");
      git(merged.dir, "push", "--quiet", "origin", "HEAD:main");
      await writeFile(join(merged.dir, "artifact.tmp"), "leftover\n");
      expect(await merged.release()).toContain("uncommitted change");

      // Refresh mirror so origin/main includes the merged commit.
      await ctx.workspaces.syncMirror(
        { user: ctx.user },
        "acme",
        ctx.origin,
        true,
        ctx.log,
      );

      // 2. Recent unmerged job-* worktree with an unpushed commit -> must stay before TTL.
      const unmerged = await ctx.workspaces.prepare(
        { user: ctx.user },
        writeSpec("job-unmerged", "lore/job-unmerged"),
        ctx.log,
      );
      await writeFile(join(unmerged.dir, "wip.txt"), "wip\n");
      git(unmerged.dir, "add", "wip.txt");
      git(unmerged.dir, "commit", "--quiet", "-m", "wip");
      expect(await unmerged.release()).toContain("1 unpushed commit");

      // 3. Killed mid-run job-* worktree on origin/main with tracked edits -> must stay before TTL.
      const midRun = await ctx.workspaces.prepare(
        { user: ctx.user },
        writeSpec("job-midrun01", "lore/job-midrun01"),
        ctx.log,
      );
      await writeFile(join(midRun.dir, "README.md"), "edited\n");
      expect(await midRun.release()).toContain("1 uncommitted change");

      // 4. Named (non-job-*) kept worktree -> must stay even past TTL.
      const named = await ctx.workspaces.prepare(
        { user: ctx.user },
        writeSpec("q5425", "lore/q5425"),
        ctx.log,
      );
      await writeFile(join(named.dir, "named.txt"), "wip\n");
      git(named.dir, "add", "named.txt");
      git(named.dir, "commit", "--quiet", "-m", "named wip");
      expect(await named.release()).toContain("1 unpushed commit");

      // 5. Active (held) job-* worktree -> must never be pruned even past TTL.
      const active = await ctx.workspaces.prepare(
        { user: ctx.user },
        writeSpec("job-active01", "lore/job-active01"),
        ctx.log,
      );

      // First pass (now): only the merged job-* worktree is pruned.
      const firstGc = await ctx.workspaces.gc(ctx.user, {
        now: Date.now(),
        ttlMs: 7 * 86_400_000,
      });
      expect(firstGc.workspaces).toEqual(["acme/job-merged01"]);
      const remainingNow = ctx.workspaces
        .list(ctx.user)
        .filter((w) => w.kind === "kept" || w.kind === "worktree")
        .map((w) => w.name)
        .sort();
      expect(remainingNow).toEqual([
        "job-active01",
        "job-midrun01",
        "job-unmerged",
        "q5425",
      ]);

      // Second pass (past TTL): unmerged and mid-run job-* worktrees are pruned;
      // active job-* and named q5425 remain.
      const secondGc = await ctx.workspaces.gc(ctx.user, {
        now: Date.now() + 8 * 86_400_000,
        ttlMs: 7 * 86_400_000,
      });
      expect(secondGc.workspaces.sort()).toEqual([
        "acme/job-midrun01",
        "acme/job-unmerged",
      ]);
      const remainingAfterTtl = ctx.workspaces
        .list(ctx.user)
        .filter((w) => w.kind === "kept" || w.kind === "worktree")
        .map((w) => w.name)
        .sort();
      expect(remainingAfterTtl).toEqual(["job-active01", "q5425"]);

      await active.release();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("refreshes chat-* workspace mtime on reuse and runs Runners.runGc() across sequential passes (#Q5425)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const chatSpec = {
        ...agent({ workspace: "chat-session-1" }),
        source: { repository: ctx.origin, mode: "read" as const },
      } as JobSpec;
      const first = await ctx.workspaces.prepare(
        { user: ctx.user },
        chatSpec,
        ctx.log,
      );
      await first.release();

      // Age the chat workspace past TTL, then reuse it on the same commit.
      const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
      await utimes(first.dir, tenDaysAgo, tenDaysAgo);
      const reused = await ctx.workspaces.prepare(
        { user: ctx.user },
        chatSpec,
        ctx.log,
      );
      await reused.release();

      const afterReuseGc = await ctx.workspaces.gc(ctx.user, {
        now: Date.now(),
        ttlMs: 7 * 86_400_000,
      });
      expect(afterReuseGc.workspaces).toEqual([]);
      expect(
        ctx.workspaces.list(ctx.user).some((w) => w.name === "chat-session-1"),
      ).toBe(true);

      // Verify Runners.runGc() clears gcInFlight so subsequent ticks actually run.
      const config = ctx.alepha.inject(ConfigStore);
      await config.set(ctx.paths.config, "runners:enabled", true);
      const runners = ctx.alepha.inject(Runners);

      await runners.runGc();

      // Create a merged kept job-* worktree after pass 1; pass 2 must prune it.
      const kept = await ctx.workspaces.prepare(
        { user: ctx.user },
        {
          ...agent({ workspace: "job-secondpass" }),
          source: {
            repository: ctx.origin,
            mode: "write",
            branch: "lore/job-secondpass",
          },
        } as JobSpec,
        ctx.log,
      );
      await writeFile(join(kept.dir, "artifact.tmp"), "leftover\n");
      expect(await kept.release()).toContain("uncommitted change");

      await runners.runGc();
      expect(
        ctx.workspaces.list(ctx.user).some((w) => w.name === "job-secondpass"),
      ).toBe(false);
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  const SCRATCH = "scratch/chat-1";
  const chatWrite = (
    origin: string,
    source: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ) =>
    ({
      ...agent({
        workspace: "chat-1",
        lane: "chat",
        session: { id: SESSION, resume: true },
        ...extra,
      }),
      source: {
        mode: "write",
        repository: origin,
        branch: SCRATCH,
        resume: true,
        ...source,
      },
    }) as JobSpec;
  const SESSION = "0193a9c2-6c55-7000-8000-0000000000e1";
  const headOf = (dir: string) => git(dir, "symbolic-ref", "--short", "HEAD");
  const commit = async (dir: string, file: string, text = `${file}\n`) => {
    await writeFile(join(dir, file), text);
    git(dir, "add", file);
    git(dir, "commit", "--quiet", "-m", file);
  };

  it("starts a writing chat on its scratch branch after its setup, and resumes it wherever its HEAD is (#Q6476)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    const open = (
      spec = chatWrite(ctx.origin, { setup: "echo ran >> .ran" }),
    ) => ctx.workspaces.prepare({ user: ctx.user }, spec, ctx.log);
    try {
      const first = await open();
      expect(headOf(first.dir)).toBe(SCRATCH);
      expect(git(first.dir, "rev-parse", "HEAD")).toBe(
        git(ctx.origin, "rev-parse", "main"),
      );
      expect(await Bun.file(join(first.dir, ".ran")).text()).toBe("ran\n");

      // An idle close with new, changed and committed work on `q/12`.
      git(first.dir, "checkout", "--quiet", "-b", "q/12");
      await commit(first.dir, "work.txt");
      await writeFile(join(first.dir, "README.md"), "edited\n");
      await writeFile(join(first.dir, "new.txt"), "new\n");
      expect(await first.release()).toBe(
        "kept acme/chat-1, 1 unpushed commit(s) and 3 uncommitted change(s)",
      );
      const second = await open();
      expect(headOf(second.dir)).toBe("q/12");
      for (const [file, text] of [
        ["work.txt", "work.txt\n"],
        ["README.md", "edited\n"],
        ["new.txt", "new\n"],
        [".ran", "ran\nran\n"],
      ] as const) {
        expect(await Bun.file(join(second.dir, file)).text()).toBe(text);
      }

      // A detached HEAD, as in the middle of a rebase.
      git(second.dir, "checkout", "--quiet", "--detach");
      expect(await second.release()).toMatch(/^kept acme\/chat-1/);
      const third = await open();
      expect(await Bun.file(join(third.dir, "new.txt")).text()).toBe("new\n");
      expect(third.commit).toBe(git(third.dir, "rev-parse", "HEAD"));
      await third.release();

      // A write-lane job there keeps its own check.
      expect(
        (await failure(open(chatWrite(ctx.origin, {}, { lane: undefined }))))
          .message,
      ).toMatch(/kept with work not pushed/);
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("resumes a writing chat whose own work breaks the setup (#Q6476)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    const open = () =>
      ctx.workspaces.prepare(
        { user: ctx.user },
        chatWrite(ctx.origin, { setup: "test ! -f broken" }),
        ctx.log,
      );
    try {
      const first = await open();
      await writeFile(join(first.dir, "broken"), "x\n");
      expect(await first.release()).toMatch(/^kept acme\/chat-1/);
      const second = await open();
      expect(existsSync(join(second.dir, "broken"))).toBe(true);
      await second.release();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("gives a job the branch an idle chat holds, the chat's work kept, and not one a chat works on (#Q6476)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    const open = () =>
      ctx.workspaces.prepare(
        { user: ctx.user },
        chatWrite(ctx.origin),
        ctx.log,
      );
    const build = () =>
      ctx.workspaces.prepare(
        { user: ctx.user },
        {
          ...agent({ workspace: "job-9" }),
          source: { mode: "write", repository: ctx.origin, branch: "e/9" },
        } as JobSpec,
        ctx.log,
      );
    try {
      const chat = await open();
      git(chat.dir, "checkout", "--quiet", "-b", "e/9");
      await commit(chat.dir, "work.txt");
      const mine = git(chat.dir, "rev-parse", "HEAD");
      await writeFile(join(chat.dir, "new.txt"), "new\n");
      expect((await failure(build())).message).toMatch(
        /checked out elsewhere on this host/,
      );
      await chat.release();

      const job = await build();
      expect(headOf(job.dir)).toBe("e/9");
      expect(existsSync(join(job.dir, "work.txt"))).toBe(false);
      await commit(job.dir, "theirs.txt");

      const again = await open();
      expect(git(again.dir, "rev-parse", "HEAD")).toBe(mine);
      expect(await Bun.file(join(again.dir, "new.txt")).text()).toBe("new\n");
      // The job's own commit on `e/9` is not the chat's to count.
      expect(await again.release()).toBe(
        "kept acme/chat-1, 1 unpushed commit(s) and 1 uncommitted change(s)",
      );
      expect(await job.release()).toMatch(/^kept acme\/job-9, 1 unpushed/);
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("runs a writing chat in a chat slot, beside a write job, and holds back no upgrade (#Q6476)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const specs: Record<string, Record<string, unknown>> = {};
    const ctx = await repo(specs);
    const mcpUrl = `${ctx.loreUrl}/mcp`;
    specs[JOB] = {
      ...chatWrite(ctx.origin),
      session: { id: SESSION },
      prompt: "sleep-forever",
      mcpUrl,
    };
    specs[JOB2] = agent({
      workspace: "w2",
      lane: "write",
      prompt: "sleep-forever",
      mcpUrl,
    });
    try {
      const ledger = ctx.alepha.inject(Ledger);
      ctx.start();
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      ctx.send(JOB, "job-run");
      await ctx.until(() => ctx.runners.runningIds("chat").includes(JOB));
      await ctx.until(() =>
        ctx.workspaces.list(ctx.user).some((w) => w.kind === "worktree"),
      );
      expect(ctx.runners.runningIds("write")).toEqual([]);
      expect(ledger.running()).toEqual([]);
      ledger.freeze();
      ledger.unfreeze();
      ctx.send(JOB2, "job-run");
      await ctx.until(() => ctx.runners.runningIds("write").includes(JOB2));
      expect(ctx.ack(JOB)).toBeUndefined();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("resumes the worktree a stopped Bay left, and makes a new one when it is gone (#Q6476)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    try {
      const left = await ctx.workspaces.prepare(
        { user: ctx.user },
        chatWrite(ctx.origin),
        ctx.log,
      );
      await writeFile(join(left.dir, "new.txt"), "new\n");

      // Never released: another Bay, its locks empty, on the same disk.
      const next = Alepha.create()
        .with(AlephaServerLinksClient)
        .with(AlephaBay);
      await next.inject(ConfigStore).load(ctx.paths.config);
      const workspaces = next.inject(Workspaces);
      const resumed = await workspaces.prepare(
        { user: ctx.user },
        chatWrite(ctx.origin),
        ctx.log,
      );
      expect(await Bun.file(join(resumed.dir, "new.txt")).text()).toBe("new\n");
      await resumed.release();

      await workspaces.remove(ctx.user, "acme", "chat-1");
      const anew = await workspaces.prepare(
        { user: ctx.user },
        chatWrite(ctx.origin),
        ctx.log,
      );
      expect(headOf(anew.dir)).toBe(SCRATCH);
      expect(await Bun.file(join(anew.dir, "new.txt")).exists()).toBe(false);
      expect(await anew.release()).toBeUndefined();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("goes on from the branch a chat pushed until it lands, then from the default branch (#Q6476)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    const open = () =>
      ctx.workspaces.prepare(
        { user: ctx.user },
        chatWrite(ctx.origin),
        ctx.log,
      );
    try {
      const first = await open();
      git(first.dir, "checkout", "--quiet", "-b", "q/12");
      await commit(first.dir, "work.txt");
      git(first.dir, "push", "--quiet", "origin", "q/12");
      expect(await first.release()).toBeUndefined();
      expect(existsSync(first.dir)).toBe(false);

      // Not landed: on `q/12`, tracking it, so a plain push continues it.
      const second = await open();
      expect(headOf(second.dir)).toBe("q/12");
      expect(existsSync(join(second.dir, "work.txt"))).toBe(true);
      await commit(second.dir, "more.txt");
      git(second.dir, "push", "--quiet", "origin", "q/12");
      expect(await second.release()).toBeUndefined();

      // Held by another worktree: its commit, on the scratch branch.
      const holder = await ctx.workspaces.prepare(
        { user: ctx.user },
        {
          ...agent({ workspace: "q12" }),
          source: { mode: "write", repository: ctx.origin, branch: "q/12" },
        } as JobSpec,
        ctx.log,
      );
      const beside = await open();
      expect(headOf(beside.dir)).toBe(SCRATCH);
      expect(existsSync(join(beside.dir, "more.txt"))).toBe(true);
      expect(await beside.release()).toBeUndefined();
      expect(await holder.release()).toBeUndefined();

      // Landed as copies of its commits on a base that moved, `q/12` left.
      const seed = join(ctx.dir, "seed");
      await commit(seed, "other.txt");
      git(seed, "fetch", "--quiet", ctx.origin, "q/12");
      git(seed, "cherry-pick", "HEAD..FETCH_HEAD");
      git(seed, "push", "--quiet", ctx.origin, "main");
      const landed = await open();
      expect(headOf(landed.dir)).toBe(SCRATCH);
      expect(landed.commit).toBe(git(seed, "rev-parse", "HEAD"));

      // Pushed under another name, then the branch deleted unlanded.
      await commit(landed.dir, "gone.txt");
      git(landed.dir, "push", "--quiet", "origin", "HEAD:refs/heads/q/13");
      expect(await landed.release()).toBeUndefined();
      const named = await open();
      expect(headOf(named.dir)).toBe("q/13");
      expect(await named.release()).toBeUndefined();
      git(ctx.origin, "branch", "-D", "q/13");
      const last = await open();
      expect(headOf(last.dir)).toBe(SCRATCH);
      expect(existsSync(join(last.dir, "gone.txt"))).toBe(false);
      expect(await last.release()).toBeUndefined();
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("removes an idle chat's worktree with nothing to keep, and answers for every branch it was on (#Q6478)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    const open = () =>
      ctx.workspaces.prepare(
        { user: ctx.user },
        chatWrite(ctx.origin),
        ctx.log,
      );
    const mirror = ctx.workspaces.mirrorDir(ctx.user, "acme");
    const heads = () =>
      git(mirror, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads");
    try {
      const untouched = await open();
      expect(await untouched.release()).toBeUndefined();
      expect(existsSync(untouched.dir)).toBe(false);
      expect(heads()).toBe("");

      // Two quests in one session: the first one's commit is not pushed.
      const two = await open();
      git(two.dir, "checkout", "--quiet", "-b", "q/12");
      await commit(two.dir, "twelve.txt");
      git(two.dir, "checkout", "--quiet", "-b", "q/13", "origin/main");
      await commit(two.dir, "thirteen.txt");
      git(two.dir, "push", "--quiet", "origin", "q/13");
      expect(await two.release()).toBe(
        "kept acme/chat-1, 1 unpushed commit(s)",
      );
      const again = await open();
      git(again.dir, "push", "--quiet", "origin", "q/12");
      expect(await again.release()).toBeUndefined();
      expect(heads()).toBe("");

      // Landed as a copy, its branch deleted and pruned, while open.
      const third = await open();
      expect(headOf(third.dir)).toBe("q/13");
      const seed = join(ctx.dir, "seed");
      await commit(seed, "other.txt");
      git(seed, "fetch", "--quiet", ctx.origin, "q/13");
      git(seed, "cherry-pick", "FETCH_HEAD");
      git(seed, "push", "--quiet", ctx.origin, "main");
      git(ctx.origin, "branch", "-D", "q/13");
      git(third.dir, "fetch", "--quiet", "--prune", "origin");
      expect(await third.release()).toBeUndefined();

      // Stopped in a rebase with a clean tree: its commits are on `q/14`.
      const rebasing = await open();
      git(rebasing.dir, "checkout", "--quiet", "-b", "q/14");
      await commit(rebasing.dir, "fourteen.txt");
      git(rebasing.dir, "push", "--quiet", "origin", "q/14");
      // The shell writes the todo list itself: `sed -i` differs on macOS.
      git(
        rebasing.dir,
        "-c",
        "sequence.editor=printf 'break\\n' >",
        "rebase",
        "--quiet",
        "-i",
        "HEAD~1",
      );
      expect(await rebasing.release()).toBe(
        "kept acme/chat-1, a rebase under way",
      );
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("deletes a kept chat-* worktree with its branches 7 days after its last job, never sooner nor while it runs (#Q6478)", async () => {
    process.env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
    const ctx = await repo();
    const open = (workspace: string) =>
      ctx.workspaces.prepare(
        { user: ctx.user },
        chatWrite(
          ctx.origin,
          { branch: `scratch/${workspace}` },
          { workspace },
        ),
        ctx.log,
      );
    const DAY = 86_400_000;
    const gc = async (days: number, ttlMs = 7 * DAY) =>
      (
        await ctx.workspaces.gc(ctx.user, {
          now: Date.now() + days * DAY,
          ttlMs,
        })
      ).workspaces.sort();
    const mirror = ctx.workspaces.mirrorDir(ctx.user, "acme");
    try {
      // New files alone, on the default branch's commit: kept all the same.
      const files = await open("chat-files");
      await writeFile(join(files.dir, "new.txt"), "new\n");
      // The job lasted days, as far as the folder's own time says.
      const old = new Date(Date.now() - 6 * DAY);
      await utimes(files.dir, old, old);
      expect(await files.release()).toContain("1 uncommitted change");

      const commits = await open("chat-commits");
      git(commits.dir, "checkout", "--quiet", "-b", "e/7");
      await commit(commits.dir, "work.txt");
      git(commits.dir, "checkout", "--quiet", "--detach");
      expect(await commits.release()).toContain("1 unpushed commit");

      // Left by a stopped Bay: nothing released it, no lock holds it.
      const left = await open("chat-left");
      await writeFile(join(left.dir, "new.txt"), "new\n");
      const next = Alepha.create()
        .with(AlephaServerLinksClient)
        .with(AlephaBay);
      await next.inject(ConfigStore).load(ctx.paths.config);
      const later = (days: number) =>
        next.inject(Workspaces).gc(ctx.user, {
          now: Date.now() + days * DAY,
          ttlMs: 7 * DAY,
        });

      expect(await gc(6)).toEqual([]);
      expect(await gc(100, 0)).toEqual([]);
      expect(await gc(8)).toEqual(["acme/chat-commits", "acme/chat-files"]);
      expect(
        git(mirror, "for-each-ref", "--format=%(refname)", "refs/heads"),
      ).toBe("refs/heads/scratch/chat-left");

      expect((await later(6)).workspaces).toEqual([]);
      expect((await later(8)).workspaces).toEqual(["acme/chat-left"]);
      expect(git(mirror, "for-each-ref", "refs/heads")).toBe("");
    } finally {
      delete process.env.BAY_ALLOW_LOCAL_REPOSITORIES;
      await ctx.cleanup();
    }
  });

  it("says in its inventory how long a kept worktree stays (#Q6478)", async () => {
    const ctx = await setup({});
    try {
      const config = ctx.alepha.inject(ConfigStore);
      await config.set(ctx.paths.config, "runners:workspaceTtl", "3d");
      await config.load(ctx.paths.config);
      const part = await (
        ctx.runners as unknown as {
          inventoryPart: () => Promise<Record<string, unknown>>;
        }
      ).inventoryPart();
      expect(part.workspaceTtl).toBe("3d");
    } finally {
      await ctx.cleanup();
    }
  });

  it("says in its inventory whether it has Docker, and whether its jobs reach it (#Q6725)", async () => {
    const ctx = await setup({});
    try {
      const runner = ctx.alepha.inject(ProcessRunner);
      const docker = async (reaches: () => Promise<boolean | undefined>) => {
        runner.reachesDocker = reaches;
        const part = await (
          ctx.runners as unknown as {
            inventoryPart: () => Promise<Record<string, unknown>>;
          }
        ).inventoryPart();
        return part.docker;
      };
      expect(await docker(async () => undefined)).toEqual({
        installed: false,
        jobs: false,
      });
      expect(await docker(async () => false)).toEqual({
        installed: true,
        jobs: false,
      });
      expect(await docker(async () => true)).toEqual({
        installed: true,
        jobs: true,
      });
      // Docker gone since the last inventory: Lore hears of it at once.
      const sent: unknown[] = [];
      const runners = ctx.runners as unknown as {
        reportDockerChange: () => Promise<void>;
        link: { connected: boolean };
        docker: { socket: string };
        inventory: { send: () => Promise<void> };
      };
      Object.defineProperty(runners.link, "connected", { value: true });
      runners.inventory.send = async () => {
        sent.push(await docker(async () => undefined));
      };
      runners.docker.socket = join(ctx.dir, "no-docker.sock");
      await runners.reportDockerChange();
      await runners.reportDockerChange();
      expect(sent).toEqual([{ installed: false, jobs: false }]);
      // One that cannot tell says nothing, and still reports its lanes.
      expect(
        await docker(async () => {
          throw new AlephaError("no shell");
        }),
      ).toBeUndefined();
    } finally {
      await ctx.cleanup();
    }
  });
});
