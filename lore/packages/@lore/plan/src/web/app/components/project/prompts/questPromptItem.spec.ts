import { describe, it } from "vitest";

import { questPromptItem } from "./questPromptItem.ts";

/**
 * The status a quest's pinned prompts are offered against, derived with the
 * precedence of `QuestResourceMapper.questStatus`.
 */
describe("questPromptItem", () => {
  const tr = ((key: string, options?: { args?: string[] }) =>
    [key, ...(options?.args ?? [])].join(" ")) as Parameters<
    typeof questPromptItem
  >[1];
  const at = "2026-11-28T10:00:00.000Z";

  it("reads a draft as draft, so a prompt refusing drafts is not offered", ({
    expect,
  }) => {
    expect(questPromptItem({ shortId: 7, draftAt: at }, tr)).toEqual({
      type: "quest",
      value: "7",
      status: "draft",
    });
  });

  it("reads a quest with no stamp as todo", ({ expect }) => {
    expect(questPromptItem({ shortId: 7 }, tr).status).toBe("todo");
  });

  it("puts a draft below shelved and on hold, as the server does", ({
    expect,
  }) => {
    expect(
      questPromptItem({ shortId: 7, draftAt: at, shelvedAt: at }, tr).status,
    ).toBe("shelved");
    expect(
      questPromptItem({ shortId: 7, draftAt: at, heldAt: at }, tr).status,
    ).toBe("on_hold");
    expect(
      questPromptItem({ shortId: 7, draftAt: at, acceptedAt: at }, tr).status,
    ).toBe("in_progress");
  });

  it("marks work-quest blocked while the quest's release waits for another", ({
    expect,
  }) => {
    expect(
      questPromptItem(
        {
          shortId: 7,
          metadata: {
            waitsForRelease: { release: "1.2.0", predecessor: "1.1.0" },
          },
        },
        tr,
      ),
    ).toEqual({
      type: "quest",
      value: "7",
      status: "todo",
      blockedPrompts: {
        "work-quest": "quest.view.accept.waitsForRelease 1.1.0",
      },
    });
  });
});
