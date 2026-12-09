import { describe, expect, it } from "vitest";

import { matchesAssignee } from "./assigneeFilterItems.tsx";

/**
 * The board's Assigned filter (#Q4823) reads a quest the way `getQuests`
 * does: on its assignee, started or not.
 */
describe("matchesAssignee", () => {
  const assigned = { acceptedBy: "u-ada" };
  const started = { acceptedBy: "u-me" };
  const free = {};
  const byAgent = { acceptedBy: "u-me", agentJobId: "job-1" };

  it("reads me as the viewer's own, started or not", () => {
    expect(matchesAssignee(started, "me", "u-me")).toBe(true);
    expect(matchesAssignee(assigned, "me", "u-me")).toBe(false);
    expect(matchesAssignee(started, "me", undefined)).toBe(false);
  });

  it("reads none, agent and a member's id", () => {
    expect(matchesAssignee(free, "none", "u-me")).toBe(true);
    expect(matchesAssignee(assigned, "none", "u-me")).toBe(false);
    expect(matchesAssignee(byAgent, "agent", "u-me")).toBe(true);
    expect(matchesAssignee(started, "agent", "u-me")).toBe(false);
    expect(matchesAssignee(assigned, "u-ada", "u-me")).toBe(true);
    expect(matchesAssignee(started, "u-ada", "u-me")).toBe(false);
  });
});
