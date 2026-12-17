import { describe, it } from "vitest";

import { epicPromptItem } from "./epicPromptItem.ts";

const tr = ((key: string, options?: { args?: string[] }) =>
  key === "epic.start.blocked"
    ? `Blocked by Epic ${options?.args?.[0] ?? ""}`
    : key) as never;

describe("epicPromptItem", () => {
  it("marks work-epic blocked when the epic's predecessor is not completed (#Q5411)", ({
    expect,
  }) => {
    expect(
      epicPromptItem(
        {
          number: 218,
          status: "ready",
          dependsOnNumber: 217,
          dependsOnStatus: "in_progress",
        },
        tr,
      ),
    ).toEqual({
      type: "epic",
      value: "218",
      status: "ready",
      blockedPrompts: { "work-epic": "Blocked by Epic 217" },
    });

    expect(
      epicPromptItem(
        {
          number: 218,
          status: "ready",
          dependsOnNumber: 217,
          dependsOnStatus: "landing",
        },
        tr,
      ),
    ).toEqual({
      type: "epic",
      value: "218",
      status: "ready",
      blockedPrompts: { "work-epic": "Blocked by Epic 217" },
    });
  });

  it("leaves blockedPrompts unset when the epic has no dependency or its predecessor is completed", ({
    expect,
  }) => {
    expect(epicPromptItem({ number: 12, status: "ready" }, tr)).toEqual({
      type: "epic",
      value: "12",
      status: "ready",
    });

    expect(
      epicPromptItem(
        {
          number: 13,
          status: "ready",
          dependsOnNumber: 12,
          dependsOnStatus: "completed",
        },
        tr,
      ),
    ).toEqual({
      type: "epic",
      value: "13",
      status: "ready",
    });
  });
});
