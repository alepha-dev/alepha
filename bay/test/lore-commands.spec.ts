import { afterEach, describe, expect, it } from "bun:test";

import type { MachineApi } from "@lore/core/machine";
import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { LinkProvider } from "alepha/server/links";

import { LoreCommands } from "../src/link/LoreCommands.ts";

/** No wait between two sends: the test counts them, not the time. */
class QuickLoreCommands extends LoreCommands {
  protected override readonly retryMillis = [1, 1, 1];
}

/** Records each wait of a retry. */
class CountingDateTime extends DateTimeProvider {
  public readonly waits: number[] = [];
  public override wait(...args: Parameters<DateTimeProvider["wait"]>) {
    this.waits.push(args[0] as number);
    return super.wait(...args);
  }
}

describe("LoreCommands.uploadOutcome", () => {
  let server: ReturnType<typeof Bun.serve> | undefined;

  afterEach(async () => {
    await server?.stop(true);
    server = undefined;
  });

  /**
   * A Lore whose `machineResult` answers each send with the next status of
   * `answers` (the last one repeats), storing the outcome on a 200.
   */
  const lore = (answers: number[]) => {
    const sent: unknown[] = [];
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/_links") {
          return Response.json({
            prefix: "/api",
            actions: {
              machineResult: {
                path: "/machines/commands/:id/result",
                method: "POST",
                contentType: "multipart/form-data",
              },
            },
          });
        }
        const form = await request.formData();
        sent.push(JSON.parse(await (form.get("file") as File).text()));
        const status = answers[Math.min(sent.length - 1, answers.length - 1)]!;
        return status === 200
          ? Response.json({ stored: true })
          : Response.json({ status, message: "no" }, { status });
      },
    });
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
      provide: DateTimeProvider,
      use: CountingDateTime,
    });
    const api = alepha.inject(LinkProvider).client<MachineApi>({
      hostname: `http://127.0.0.1:${server.port}`,
    });
    return {
      sent,
      api,
      commands: alepha.inject(QuickLoreCommands),
      clock: alepha.inject(DateTimeProvider) as CountingDateTime,
    };
  };

  it("sends the outcome once when Lore stores it", async () => {
    const { sent, api, commands } = lore([200]);
    await commands.uploadOutcome(api, "c1", { status: "done" });
    expect(sent).toEqual([{ status: "done" }]);
  });

  it("sends it again after a 5xx, until Lore stores it", async () => {
    const { sent, api, commands } = lore([500, 503, 200]);
    await commands.uploadOutcome(api, "c1", { status: "done" });
    expect(sent).toHaveLength(3);
  });

  it("stops after its retries, without throwing", async () => {
    const { sent, api, commands } = lore([500]);
    await commands.uploadOutcome(api, "c1", { status: "done" });
    expect(sent).toHaveLength(4);
  });

  it("sends it again after a 408 or a 429", async () => {
    const { sent, api, commands } = lore([408, 429, 200]);
    await commands.uploadOutcome(api, "c1", { status: "done" });
    expect(sent).toHaveLength(3);
  });

  it("never sends another 4xx again", async () => {
    const { sent, api, commands } = lore([400]);
    await commands.uploadOutcome(api, "c1", { status: "done" });
    expect(sent).toHaveLength(1);
  });

  it("takes a 404 after a failed send as the result already stored", async () => {
    const { sent, api, commands } = lore([502, 404, 200]);
    await commands.uploadOutcome(api, "c1", { status: "done" });
    expect(sent).toHaveLength(2);
  });

  it("sends it again when Lore cannot be reached", async () => {
    const { api, commands, clock } = lore([200]);
    await server!.stop(true);
    await commands.uploadOutcome(api, "c1", { status: "done" });
    expect(clock.waits).toEqual([1, 1, 1]);
  });
});
