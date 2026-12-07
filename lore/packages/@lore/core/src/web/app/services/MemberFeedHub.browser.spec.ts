import { Alepha } from "alepha";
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
