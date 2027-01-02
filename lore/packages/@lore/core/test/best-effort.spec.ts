import { BestEffort, MentionNotifier, ProjectRoster } from "@lore/core/api";
import { $inject, AbortedError, Alepha } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { AlephaOrm, DatabaseProvider } from "alepha/orm";
import { describe, it } from "vitest";

/**
 * A roster whose read its request's abort refuses, as a repository read is.
 */
class AbortableRoster extends ProjectRoster {
  protected readonly container = $inject(Alepha);
  public reads = 0;

  public override async of(): Promise<[]> {
    this.container.context.signal.throwIfAborted();
    this.reads++;
    return [];
  }
}

/**
 * A best-effort step that throws never fails its action, and says so at the
 * level the crash reporter reads: error for a failure, warning for a job
 * cancelled under it (#Q6937). It finishes when its client left (#Q6942).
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
    const run = (error: Error, gone: boolean, cancellable = false) =>
      alepha.context.run(() =>
        alepha.context.withSignal(client.signal, () =>
          bestEffort.run(
            "Link sync",
            async () => {
              if (gone) client.abort(new AbortedError("Client disconnected"));
              throw error;
            },
            { cancellable },
          ),
        ),
      );
    return { alepha, bestEffort, logs, run };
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

  const left = () => AbortSignal.abort(new AbortedError("Client disconnected"));

  it("finishes a step whose client left, reads included (#Q6942)", async ({
    expect,
  }) => {
    const { alepha, bestEffort, logs } = await boot();
    const database = alepha.inject(DatabaseProvider);
    const answer = await alepha.context.run(() =>
      alepha.context.withSignal(left(), () =>
        bestEffort.run("Link sync", () =>
          // What a repository read goes through.
          database.statement("read", { inTransaction: false }, async () => 42),
        ),
      ),
    );
    expect(answer).toBe(42);
    expect(logs.wasLogged("Link sync")).toBe(false);
  });

  it("is not cut by the app's stop either, which drains its request (#Q6942)", async ({
    expect,
  }) => {
    const { alepha, bestEffort } = await boot();
    const going = Promise.withResolvers<void>();
    const seen: boolean[] = [];
    const step = alepha.context.run(() =>
      alepha.context.withSignal(new AbortController().signal, () =>
        bestEffort.run("Webhook", async () => {
          await going.promise;
          // What an outbound call would run under.
          seen.push(alepha.context.signal.aborted);
        }),
      ),
    );
    await alepha.stop();
    expect(alepha.context.appSignal.aborted).toBe(true);
    going.resolve();
    await step;
    expect(seen).toEqual([false]);
  });

  it("writes its context where its caller does", async ({ expect }) => {
    const { alepha, bestEffort } = await boot();
    await alepha.context.run(async () => {
      await bestEffort.run("Remember", async () => {
        alepha.context.set("remembered", "yes");
      });
      expect(alepha.context.get("remembered")).toBe("yes");
    });
  });

  it("logs a cancellable step cut short with its job as a warning", async ({
    expect,
  }) => {
    const { logs, run } = await boot();
    const error = new AbortedError("Job cancelled");
    expect(await run(error, true, true)).toBeUndefined();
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

  it("reads the roster of a comment whose client left (#Q6942)", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "debug", DATABASE_URL: ":memory:" },
    })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with({ provide: ProjectRoster, use: AbortableRoster })
      .with(AlephaOrm);
    const mentions = alepha.inject(MentionNotifier);
    const roster = alepha.inject(AbortableRoster);
    const logs = alepha.inject(MemoryDestinationProvider);
    await alepha.start();

    await alepha.context.run(() =>
      alepha.context.withSignal(left(), () =>
        mentions.notify({
          subject: { projectId: 1, reference: "#Q1" } as never,
          authorId: crypto.randomUUID(),
          commentId: 1,
          body: "@fabrice have a look",
        }),
      ),
    );

    expect(roster.reads).toBe(1);
    const label = "Failed to deliver mentions for a comment";
    expect(logs.wasLogged(label)).toBe(false);
  });
});
