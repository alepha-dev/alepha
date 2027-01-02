import { BestEffort, MentionNotifier, ProjectRoster } from "@lore/core/api";
import { $inject, AbortedError, Alepha } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { AlephaOrm } from "alepha/orm";
import { describe, it } from "vitest";

/**
 * A roster read its request's abort cuts short, as a repository read is.
 */
class CutShortRoster extends ProjectRoster {
  protected readonly container = $inject(Alepha);

  public override async of(): Promise<never> {
    throw this.container.context.signal.reason;
  }
}

/**
 * A best-effort step that throws never fails its action, and says so at the
 * level the crash reporter reads: error for a failure, warning for a client
 * that left (#Q6937).
 */
describe("BestEffort", () => {
  const boot = async () => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "debug", DATABASE_URL: ":memory:" },
    })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with(AlephaOrm);
    const bestEffort = alepha.inject(BestEffort);
    const logs = alepha.inject(MemoryDestinationProvider);
    await alepha.start();
    const client = new AbortController();
    /**
     * Run a step that throws `error`, its client gone first when `gone`.
     */
    const run = (error: Error, gone: boolean) =>
      alepha.context.run(() =>
        alepha.context.withSignal(client.signal, () =>
          bestEffort.run("Link sync", async () => {
            if (gone) client.abort(new AbortedError("Client disconnected"));
            throw error;
          }),
        ),
      );
    return { logs, run };
  };

  it("logs a failed step at error, its client gone or not", async ({
    expect,
  }) => {
    for (const gone of [false, true]) {
      const { logs, run } = await boot();
      expect(await run(new Error("disk full"), gone)).toBeUndefined();
      expect(logs.wasLogged("Link sync", "ERROR")).toBe(true);
    }
  });

  it("logs a step cut short by its client as a warning", async ({ expect }) => {
    const { logs, run } = await boot();
    const error = new AbortedError("Client disconnected");
    expect(await run(error, true)).toBeUndefined();
    expect(logs.wasLogged("Link sync", "WARN")).toBe(true);
    expect(logs.wasLogged("Link sync", "ERROR")).toBe(false);
  });

  it("keeps an abort from elsewhere an error, its client still there", async ({
    expect,
  }) => {
    const { logs, run } = await boot();
    await run(new AbortedError("Upstream closed"), false);
    expect(logs.wasLogged("Link sync", "ERROR")).toBe(true);
  });

  it("covers the mentions of a comment whose client left", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "debug", DATABASE_URL: ":memory:" },
    })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with({ provide: ProjectRoster, use: CutShortRoster })
      .with(AlephaOrm);
    const mentions = alepha.inject(MentionNotifier);
    const logs = alepha.inject(MemoryDestinationProvider);
    await alepha.start();
    const gone = AbortSignal.abort(new AbortedError("Client disconnected"));

    const named = await alepha.context.run(() =>
      alepha.context.withSignal(gone, () =>
        mentions.notify({
          subject: { projectId: 1, reference: "#Q1" } as never,
          authorId: crypto.randomUUID(),
          commentId: 1,
          body: "@fabrice have a look",
        }),
      ),
    );

    expect(named).toEqual([]);
    const label = "Failed to deliver mentions for a comment";
    expect(logs.wasLogged(label, "WARN")).toBe(true);
    expect(logs.wasLogged(label, "ERROR")).toBe(false);
  });
});
