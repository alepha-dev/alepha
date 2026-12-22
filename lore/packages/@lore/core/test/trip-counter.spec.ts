import { TripCounter } from "@lore/core/testing";
import { Alepha } from "alepha";
import { afterEach, describe, it } from "vitest";

/**
 * What `TripCounter` calls a trip, on the event a repository emits before a
 * statement: what a statement waited for decides, never when it started
 * (#Q6002).
 */
describe("TripCounter", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async () => {
    const app = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
      TripCounter,
    );
    alepha = app;
    const trips = app.inject(TripCounter);
    await app.start();
    trips.reset();
    const read = (tableName: string) =>
      app.events.emit("repository:read:before", {
        tableName,
        query: {},
      } as never);
    return { trips, read };
  };

  /**
   * A machine that gives this process nothing for a while.
   */
  const stall = (ms: number) => {
    const until = performance.now() + ms;
    while (performance.now() < until);
  };

  it("counts statements issued together as one trip, however late one starts", async ({
    expect,
  }) => {
    const { trips, read } = await boot();
    await Promise.all([
      read("quests"),
      (async () => {
        // Past the hold, in pieces the first statement's timer fires between.
        for (let turn = 0; turn < 5; turn++) {
          stall(20);
          await new Promise((resolve) => setImmediate(resolve));
        }
        await read("epics");
      })(),
    ]);
    expect(trips.chain).toEqual([["quests", "epics"]]);
    expect(trips.statements).toBe(2);
  });

  it("counts a statement that waited for another as a trip of its own", async ({
    expect,
  }) => {
    const { trips, read } = await boot();
    await Promise.all([
      read("quests").then(() => read("comments")),
      read("epics"),
    ]);
    await read("folios");
    expect(trips.chain).toEqual([
      ["quests", "epics"],
      ["comments"],
      ["folios"],
    ]);
    expect(trips.trips).toBe(3);
  });

  it("starts again from nothing after a reset, a held statement included", async ({
    expect,
  }) => {
    const { trips, read } = await boot();
    const before = read("quests");
    trips.reset();
    await Promise.all([before, read("epics")]);
    expect(trips.chain).toEqual([["epics"]]);
  });
});
