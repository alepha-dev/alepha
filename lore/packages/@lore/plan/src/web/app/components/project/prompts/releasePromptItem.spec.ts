import { describe, it } from "vitest";

import { releasePromptItem } from "./releasePromptItem.ts";

const tr = ((key: string, options?: { args?: string[] }) =>
  [key, ...(options?.args ?? [])].join(" ")) as never;

const progress = (completed: number, total: number, inProgress = 0) => ({
  completed,
  inProgress,
  shelved: 2,
  total,
});

describe("releasePromptItem", () => {
  it("gives an open release by its tag, free to run once every quest is done", ({
    expect,
  }) => {
    expect(
      releasePromptItem({ tag: "1.2.0", progress: progress(3, 3) }, tr),
    ).toEqual({ type: "release", value: "1.2.0", status: "open" });
  });

  it("says why an empty or unfinished release is blocked", ({ expect }) => {
    const blocked = (completed: number, total: number, inProgress = 0) =>
      releasePromptItem(
        { tag: "1.2.0", progress: progress(completed, total, inProgress) },
        tr,
      )?.blocked;
    expect(blocked(0, 0)).toBe("release.prompt.empty");
    expect(blocked(2, 3)).toBe("release.prompt.left.one");
    expect(blocked(1, 4, 1)).toBe("release.prompt.left.many 3");
  });

  it("never blocks a published release, whatever it froze", ({ expect }) => {
    expect(
      releasePromptItem(
        {
          tag: "1.2.0",
          releasedAt: "2026-12-22T10:00:00.000Z",
          progress: progress(1, 4),
        },
        tr,
      ),
    ).toEqual({ type: "release", value: "1.2.0", status: "published" });
  });

  it("says a draft release is one (#Q6382)", ({ expect }) => {
    expect(
      releasePromptItem(
        {
          tag: "2.0.0",
          draftAt: "2026-12-22T10:00:00.000Z",
          progress: progress(0, 1),
        },
        tr,
      ),
    ).toMatchObject({ value: "2.0.0", status: "draft" });
  });

  it("gives nothing for a release with no tag", ({ expect }) => {
    expect(releasePromptItem({ progress: progress(1, 1) }, tr)).toBeUndefined();
  });
});
