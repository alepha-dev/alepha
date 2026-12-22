import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { QueryCache } from "alepha/react";
import { afterEach, describe, it } from "vitest";

import { MemberFeedHub } from "./MemberFeedHub.ts";

/**
 * The page's one member feed (#Q4759): frames reach the listeners of their
 * kind, a resync reaches them all, and a hidden tab never reads because of a
 * frame.
 */
describe("MemberFeedHub", () => {
  let hidden = false;
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });

  afterEach(() => {
    hidden = false;
  });

  const boot = () => {
    const alepha = Alepha.create();
    return {
      hub: alepha.inject(MemberFeedHub),
      queries: alepha.inject(QueryCache),
      dateTime: alepha.inject(DateTimeProvider),
    };
  };

  it("hands a frame to the listeners of its kind only, and a resync to every one", ({
    expect,
  }) => {
    const { hub } = boot();
    const jobs: unknown[] = [];
    const chat: unknown[] = [];
    let resyncs = 0;
    const off = hub.on("job.changed", (data) => jobs.push(data));
    hub.on("chat", (data) => chat.push(data));
    hub.onResync(() => {
      resyncs += 1;
    });

    hub.publish({ kind: "job.changed", data: { jobId: "a" } });
    hub.resync();
    off();
    hub.publish({ kind: "job.changed", data: { jobId: "b" } });

    expect(jobs).toEqual([{ jobId: "a" }]);
    expect(chat).toEqual([]);
    expect(resyncs).toBe(1);
  });

  it("invalidates at once in a visible tab", ({ expect }) => {
    const { hub, queries } = boot();
    queries.set(["host-jobs", 1], ["old"]);

    hub.refresh(["host-jobs"]);

    expect(queries.get(["host-jobs", 1])).toBeUndefined();
  });

  it("reads a burst of refreshes of one key twice: at once, then once after it (#Q5924)", async ({
    expect,
  }) => {
    const { hub, queries, dateTime } = boot();
    dateTime.pause();
    let reads = 0;
    const read = () => {
      if (queries.get(["job", "a"])) return;
      reads += 1;
      queries.set(["job", "a"], "read");
    };
    read();

    for (let i = 0; i < 7; i += 1) {
      hub.refresh(["job", "a"]);
      read();
    }
    expect(reads).toBe(2);

    await dateTime.travel(MemberFeedHub.REFRESH_EVERY_MS);
    read();
    expect(reads).toBe(3);

    // Nothing asked since: nothing is read again.
    await dateTime.travel(MemberFeedHub.REFRESH_EVERY_MS * 4);
    read();
    expect(reads).toBe(3);
  });

  it("delays one key without delaying another", ({ expect }) => {
    const { hub, queries } = boot();
    hub.refresh(["job", "a"]);
    queries.set(["job", "b"], "old");

    hub.refresh(["job", "b"]);

    expect(queries.get(["job", "b"])).toBeUndefined();
  });

  it("only marks a key in a hidden tab, and invalidates it once the tab is visible again", ({
    expect,
  }) => {
    const { hub, queries } = boot();
    queries.set(["host-jobs", 1], ["old"]);
    hidden = true;

    hub.refresh(["host-jobs"]);
    hub.refresh(["host-jobs"]);
    expect(queries.get(["host-jobs", 1])?.data).toEqual(["old"]);

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(queries.get(["host-jobs", 1])).toBeUndefined();
  });
});
