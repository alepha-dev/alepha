import type { TraceLoreCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";
import { describe, expect, it } from "vitest";

import { JobLoreItems } from "./JobLoreItems.ts";

const lore = (
  id: string,
  card: Omit<TraceLoreCard, "type">,
  state: JobChildCardStep["state"] = "done",
): JobChildCardStep => ({
  id,
  name: card.tool,
  state,
  card: { type: "lore", ...card },
});

describe("JobLoreItems (#Q5769)", () => {
  it("maps the write tools to item cards and leaves the rest to the trace", () => {
    const items = JobLoreItems.map([
      lore("a", {
        tool: "quest_accept",
        entity: "quest",
        number: 6,
        status: "in_progress",
      }),
      lore("b", { tool: "quest_update", entity: "quest", number: 6 }),
      lore("c", {
        tool: "quest_objective_set",
        entity: "quest",
        number: 6,
        objective: { id: 1, title: "Spec", completed: true },
        objectivesDone: 2,
        objectivesTotal: 2,
      }),
      lore("d", {
        tool: "quest_complete",
        entity: "quest",
        number: 6,
        status: "landing",
      }),
      lore("e", {
        tool: "quest_create",
        entity: "quest",
        number: 7,
        created: true,
      }),
      lore("f", { tool: "folio_update", entity: "folio", number: 3 }),
      lore("g", { tool: "epic_update", entity: "epic", number: 2 }),
      lore(
        "h",
        { tool: "quest_hold", entity: "quest", number: 9, status: "on_hold" },
        "failed",
      ),
    ]);
    expect([...items.entries()].map(([id, item]) => [id, item.kind])).toEqual([
      ["a", "status"],
      ["c", "objective"],
      ["d", "status"],
      ["e", "created"],
      ["f", "folio"],
    ]);
    // The previous status and objectives come from the session's earlier cards.
    expect(items.get("a")).toMatchObject({ kind: "status" });
    expect(items.get("a")).not.toHaveProperty("from");
    expect(items.get("d")).toMatchObject({
      from: "in_progress",
      objectives: { done: 2, total: 2 },
    });
  });
});
