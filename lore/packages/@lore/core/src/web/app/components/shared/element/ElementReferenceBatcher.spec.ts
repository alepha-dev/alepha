import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { ElementReferenceBatcher } from "./ElementReferenceBatcher.ts";

class TestBatcher extends ElementReferenceBatcher {
  public testWaitOf = this.waitOf.bind(this);
}

describe("ElementReferenceBatcher", () => {
  const setup = () => {
    const alepha = Alepha.create();
    const clock = alepha.inject(DateTimeProvider);
    clock.pause();
    const calls: number[][] = [];
    const fetcher = async (ids: number[]) => {
      calls.push(ids);
      return ids
        .filter((number) => number < 900)
        .map((number) => ({ number, title: `Quest ${number}` }));
    };
    return { batcher: alepha.inject(TestBatcher), calls, clock, fetcher };
  };

  it("sends the first batch at once and spaces the next ones, per bucket", async ({
    expect,
  }) => {
    const { batcher, clock, fetcher } = setup();
    expect(batcher.testWaitOf("quest:1")).toBe(0);

    await batcher.load("quest:1", [1, 2, 3], fetcher);

    expect(batcher.testWaitOf("quest:1")).toBe(500);
    expect(batcher.testWaitOf("folio:1")).toBe(0);
    expect(batcher.testWaitOf("quest:2")).toBe(0);

    await clock.travel(200, "milliseconds");
    expect(batcher.testWaitOf("quest:1")).toBe(300);
    await clock.travel(1, "second");
    expect(batcher.testWaitOf("quest:1")).toBe(0);
  });

  it("groups the lookups made while a batch waits", async ({ expect }) => {
    const { batcher, calls, fetcher } = setup();
    await batcher.load("quest:1", [1], fetcher);

    const second = batcher.load("quest:1", [1, 2], fetcher);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const third = batcher.load("quest:1", [1, 2, 3], fetcher);

    expect((await second).map((ref) => ref.number)).toEqual([1, 2]);
    expect((await third).map((ref) => ref.number)).toEqual([1, 2, 3]);
    expect(calls).toEqual([[1], [2, 3]]);
  });

  it("answers what it already resolved without asking", async ({ expect }) => {
    const { batcher, calls, clock, fetcher } = setup();
    expect(batcher.resolved("quest:1", [1])).toEqual([]);

    await batcher.load("quest:1", [1, 999], fetcher);

    expect(batcher.resolved("quest:1", [1, 2, 999])).toEqual([
      { number: 1, title: "Quest 1" },
    ]);
    expect(calls).toHaveLength(1);

    await clock.travel(6, "minutes");
    expect(batcher.resolved("quest:1", [1])).toEqual([]);
  });
});
