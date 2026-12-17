import { describe, it } from "vitest";

import { isRefresh, liveRefresh } from "../utils/liveRefresh.ts";

describe("liveRefresh", () => {
  it("enables polling with defaults when live is true and disables it when false", ({
    expect,
  }) => {
    expect(liveRefresh(true)).toEqual({
      staleTime: [10, "seconds"],
      refetchOnFocus: true,
      runEvery: [15, "seconds"],
    });

    expect(liveRefresh(false)).toEqual({
      staleTime: [10, "seconds"],
      refetchOnFocus: true,
      runEvery: undefined,
    });
  });

  it("supports custom staleTime and runEvery overrides", ({ expect }) => {
    expect(
      liveRefresh(true, { staleTime: [5, "seconds"], runEvery: 3_000 }),
    ).toEqual({
      staleTime: [5, "seconds"],
      refetchOnFocus: true,
      runEvery: 3_000,
    });

    expect(
      liveRefresh(false, { staleTime: [5, "seconds"], runEvery: 3_000 }),
    ).toEqual({
      staleTime: [5, "seconds"],
      refetchOnFocus: true,
      runEvery: undefined,
    });
  });
});

describe("isRefresh", () => {
  it("returns false when next has an older updatedAt than current", ({
    expect,
  }) => {
    expect(
      isRefresh(
        { updatedAt: "2026-12-17T10:00:00.000Z", title: "old" } as never,
        { updatedAt: "2026-12-17T10:01:00.000Z", title: "new" } as never,
      ),
    ).toBe(false);
  });

  it("returns false when next and current are structurally equal", ({
    expect,
  }) => {
    expect(
      isRefresh(
        { updatedAt: "2026-12-17T10:01:00.000Z", title: "same" } as never,
        { updatedAt: "2026-12-17T10:01:00.000Z", title: "same" } as never,
      ),
    ).toBe(false);
  });

  it("returns true when updatedAt is equal or newer and content changed", ({
    expect,
  }) => {
    expect(
      isRefresh(
        { updatedAt: "2026-12-17T10:01:00.000Z", progress: 2 } as never,
        { updatedAt: "2026-12-17T10:01:00.000Z", progress: 1 } as never,
      ),
    ).toBe(true);

    expect(
      isRefresh(
        { updatedAt: "2026-12-17T10:02:00.000Z", title: "updated" } as never,
        { updatedAt: "2026-12-17T10:01:00.000Z", title: "old" } as never,
      ),
    ).toBe(true);
  });

  it("compares structurally when updatedAt is omitted", ({ expect }) => {
    expect(isRefresh({ a: 1 } as never, { a: 2 } as never)).toBe(true);
    expect(isRefresh({ a: 1 } as never, { a: 1 } as never)).toBe(false);
  });
});
