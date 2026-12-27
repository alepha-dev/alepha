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

  describe("the rows of a card (#Q6433)", () => {
    interface Row {
      number: number;
      title: string;
      done: number;
    }
    const rowsOf = (calls: number[][]) => ({
      fetcher: async (ids: number[]) => {
        calls.push(ids);
        return ids.map((number) => ({
          number,
          title: `Row ${number}`,
          done: 1,
        }));
      },
      idOf: (row: Row) => row.number,
    });

    it("groups the cards mounted together with the links beside them, in one read of the rows", async ({
      expect,
    }) => {
      const { batcher, calls, fetcher } = setup();
      const reads: number[][] = [];
      const [first, links, second] = await Promise.all([
        batcher.loadRows("quest:1", [2, 1], rowsOf(reads)),
        batcher.load("quest:1", [5], fetcher),
        batcher.loadRows("quest:1", [3], rowsOf(reads)),
      ]);
      expect(reads).toEqual([[1, 2, 3, 5]]);
      expect(calls).toEqual([]);
      expect(first.map((row) => [row.number, row.done])).toEqual([
        [2, 1],
        [1, 1],
      ]);
      expect(second).toHaveLength(1);
      expect(links[0].title).toBe("Row 5");
    });

    it("never answers a row from the cache, and lets a link read what a row brought", async ({
      expect,
    }) => {
      const { batcher, calls, fetcher } = setup();
      const reads: number[][] = [];
      await batcher.load("quest:1", [1], fetcher);
      await batcher.loadRows("quest:1", [1, 2], rowsOf(reads));
      await batcher.loadRows("quest:1", [1, 2], rowsOf(reads));
      expect(reads).toEqual([
        [1, 2],
        [1, 2],
      ]);
      await batcher.load("quest:1", [2], fetcher);
      expect(calls).toEqual([[1]]);
    });

    it("reads string ids, at most maxIds a request", async ({ expect }) => {
      const { batcher } = setup();
      const reads: string[][] = [];
      const rows = await batcher.loadRows("job:1", ["c", "a", "b"], {
        fetcher: async (ids: string[]) => {
          reads.push(ids);
          return ids.map((id) => ({ id }));
        },
        idOf: (row) => row.id,
        maxIds: 2,
      });
      expect(reads).toEqual([["a", "b"], ["c"]]);
      expect(rows.map((row) => row.id)).toEqual(["c", "a", "b"]);
    });
  });
});
