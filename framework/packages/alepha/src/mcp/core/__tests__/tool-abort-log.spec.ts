import { $hook, $inject, AbortedError, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { $action } from "alepha/server";
import { describe, it } from "vitest";

import { $tool, AlephaMcp, McpServerProvider } from "../index.ts";

/**
 * What the handlers do once they have started, and how each call ended.
 */
class Probe {
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);

  public started?: () => void;
  public ends: Array<{ name: string; outcome: string }> = [];

  protected readonly onEnd = $hook({
    on: "mcp:tool:call:end",
    handler: ({ name, outcome }) => {
      this.ends.push({ name, outcome });
    },
  });

  /**
   * Wait for the call's signal, then throw `error`, or the abort itself.
   */
  public async untilAborted(error?: Error): Promise<string> {
    const { signal } = this.alepha.context;
    const aborted = new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    this.started?.();
    await aborted;
    throw error ?? signal.reason;
  }

  /**
   * An abort of something else the handler called, its client still there.
   */
  public async abortedElsewhere(): Promise<string> {
    throw new AbortedError("Upstream closed");
  }

  public async tooLong(): Promise<string> {
    this.started?.();
    await this.dateTime.wait([1, "hours"]);
    return "done";
  }
}

class Tools {
  protected readonly probe = $inject(Probe);

  toolWaits = $tool({
    description: "Waits for its signal",
    handler: () => this.probe.untilAborted(),
  });

  toolBreaks = $tool({
    description: "Breaks as its client leaves",
    handler: () => this.probe.untilAborted(new Error("connection reset")),
  });

  toolElsewhere = $tool({
    description: "Reports somebody else's abort",
    handler: () => this.probe.abortedElsewhere(),
  });

  toolTooLong = $tool({
    description: "Takes an hour",
    timeout: [30, "seconds"],
    handler: () => this.probe.tooLong(),
  });
}

class Api {
  protected readonly probe = $inject(Probe);

  actionWaits = $action({
    method: "GET",
    path: "/waits",
    description: "Waits for its signal",
    mcp: true,
    handler: () => this.probe.untilAborted(),
  });

  actionBreaks = $action({
    method: "GET",
    path: "/breaks",
    description: "Breaks as its client leaves",
    mcp: true,
    handler: () => this.probe.untilAborted(new Error("connection reset")),
  });

  actionElsewhere = $action({
    method: "GET",
    path: "/elsewhere",
    description: "Reports somebody else's abort",
    mcp: true,
    handler: () => this.probe.abortedElsewhere(),
  });

  actionTooLong = $action({
    method: "GET",
    path: "/too-long",
    description: "Takes an hour",
    timeout: [30, "seconds"],
    mcp: true,
    handler: () => this.probe.tooLong(),
  });
}

/**
 * A client that leaves during a tool call is not a failure of the tool
 * (#Q6937): the crash reporter sends every line logged at error level with an
 * `Error`, and each disconnect reached it as `ABORTED: Client disconnected`.
 */
describe("MCP tool calls cut short by their client", () => {
  const boot = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "debug" } })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with(AlephaMcp)
      .with(Probe)
      .with(Tools)
      .with(Api);
    const logs = alepha.inject(MemoryDestinationProvider);
    await alepha.start();
    const probe = alepha.inject(Probe);
    const client = new AbortController();
    const call = (name: string) =>
      alepha.context.run(() =>
        alepha.context.withSignal(client.signal, () =>
          alepha.inject(McpServerProvider).handleMessage({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: {} },
          }),
        ),
      );
    /**
     * Call `name`, and do `then` once its handler runs.
     */
    const during = async (name: string, then: () => unknown) => {
      const started = new Promise<void>((resolve) => {
        probe.started = resolve;
      });
      const answer = call(name);
      await started;
      await then();
      return answer;
    };
    const leave = () => client.abort(new AbortedError("Client disconnected"));
    const aboveDebug = () =>
      logs.logs.filter((it) => ["INFO", "WARN", "ERROR"].includes(it.level));
    return { alepha, logs, probe, call, during, leave, aboveDebug };
  };

  for (const name of ["toolWaits", "actionWaits"]) {
    it(`logs nothing above debug, and ends aborted (${name})`, async ({
      expect,
    }) => {
      const { logs, probe, during, leave, aboveDebug } = await boot();
      const before = aboveDebug().length;

      const answer = await during(name, leave);

      expect(answer).toBeNull();
      expect(aboveDebug().slice(before)).toEqual([]);
      expect(logs.wasLogged(`MCP tool "${name}" aborted`, "DEBUG")).toBe(true);
      expect(probe.ends).toEqual([{ name, outcome: "aborted" }]);
    });
  }

  it("throws the abort of a task's run, and ends aborted", async ({
    expect,
  }) => {
    const { alepha, probe, aboveDebug } = await boot();
    const before = aboveDebug().length;
    const worker = new AbortController();
    const reason = new AbortedError("Job cancelled");
    probe.started = () => worker.abort(reason);

    const run = alepha.context.run(() =>
      alepha.context.withSignal(worker.signal, () =>
        alepha.inject(McpServerProvider).runTask({
          tool: "toolWaits",
          arguments: {},
          clientKey: "client-a",
          taskId: "task-1",
          answers: {},
          signal: worker.signal,
        }),
      ),
    );

    await expect(run).rejects.toBe(reason);
    expect(aboveDebug().slice(before)).toEqual([]);
    expect(probe.ends).toEqual([{ name: "toolWaits", outcome: "aborted" }]);
  });

  for (const name of ["toolBreaks", "actionBreaks"]) {
    it(`keeps a real failure an error, its client gone or not (${name})`, async ({
      expect,
    }) => {
      const { logs, probe, during, leave } = await boot();

      await during(name, leave);

      expect(logs.wasLogged(`MCP tool "${name}" failed`, "ERROR")).toBe(true);
      expect(probe.ends).toEqual([{ name, outcome: "error" }]);
    });
  }

  for (const name of ["toolElsewhere", "actionElsewhere"]) {
    it(`keeps an abort that is not the call's own an error (${name})`, async ({
      expect,
    }) => {
      const { logs, probe, call } = await boot();

      await call(name);

      expect(logs.wasLogged(`MCP tool "${name}" failed`, "ERROR")).toBe(true);
      expect(probe.ends).toEqual([{ name, outcome: "error" }]);
    });
  }

  for (const name of ["toolTooLong", "actionTooLong"]) {
    it(`keeps a timeout an error (${name})`, async ({ expect }) => {
      const { alepha, logs, probe, during } = await boot();

      await during(name, () =>
        alepha.inject(DateTimeProvider).travel([31, "seconds"]),
      );

      expect(logs.wasLogged(`MCP tool "${name}" failed`, "ERROR")).toBe(true);
      expect(probe.ends).toEqual([{ name, outcome: "error" }]);
    });
  }
});
