import { describe, it } from "vitest";

import { QuestAssignedAt } from "../src/api/services/QuestAssignedAt.ts";

const ANA = "ana";
const BEN = "ben";
const assignedAt = new QuestAssignedAt();

describe("QuestAssignedAt (#E196)", () => {
  it("dates the wait from the assign naming the assignee", ({ expect }) => {
    expect(
      assignedAt.of({
        acceptedBy: BEN,
        history: [
          { at: "t1", by: ANA, action: "assigned", targetUserId: BEN },
          { at: "t2", by: ANA, action: "commented" },
        ],
      }),
    ).toBe("t1");
  });

  it("dates it from the assignee's own take, then a stop that kept them", ({
    expect,
  }) => {
    const history = [
      { at: "t1", by: ANA, action: "assigned", targetUserId: BEN },
      { at: "t2", by: BEN, action: "assigned" },
    ];
    expect(assignedAt.of({ acceptedBy: BEN, history })).toBe("t2");
    expect(
      assignedAt.of({
        acceptedBy: BEN,
        history: [...history, { at: "t3", by: BEN, action: "stopped" }],
      }),
    ).toBe("t3");
  });

  it("answers nothing on a started quest or one nobody holds", ({ expect }) => {
    const history = [
      { at: "t1", by: ANA, action: "assigned", targetUserId: BEN },
    ];
    expect(
      assignedAt.of({ acceptedBy: BEN, acceptedAt: "t2", history }),
    ).toBeUndefined();
    expect(assignedAt.of({ history })).toBeUndefined();
  });
});
