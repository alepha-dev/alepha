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
      ["b", "update"],
      ["c", "objective"],
      ["d", "status"],
      ["e", "quest"],
      ["f", "text"],
      ["g", "update"],
    ]);
    // The previous status and objectives come from the session's earlier cards.
    expect(items.get("a")).toMatchObject({ kind: "status" });
    expect(items.get("a")).not.toHaveProperty("from");
    expect(items.get("d")).toMatchObject({
      from: "in_progress",
      objectives: { done: 2, total: 2 },
    });
  });

  const filing = (
    id: string,
    state: JobChildCardStep["state"] = "done",
    run = 0,
  ): JobChildCardStep => ({
    ...lore(
      id,
      { tool: "quest_create", entity: "quest", created: true },
      state,
    ),
    run,
  });
  const kinds = (steps: JobChildCardStep[]) =>
    [...JobLoreItems.map(steps).entries()].map(([id, item]) => [id, item.kind]);

  it("draws a call while it is written, and why it was refused (#Q6591)", () => {
    expect(JobLoreItems.map([filing("a", "running")]).get("a")).toMatchObject({
      kind: "quest",
      pending: true,
    });
    expect(kinds([filing("a", "failed")])).toEqual([["a", "refused"]]);
    // Cancelled: its line of the trace says so.
    expect(kinds([filing("a", "denied")])).toEqual([]);
  });

  it("puts quests filed in a row in one card (#Q6591)", () => {
    const items = JobLoreItems.map([
      filing("a"),
      filing("b", "failed"),
      filing("c", "running"),
    ]);
    expect(items.get("a")).toMatchObject({
      kind: "quests",
      quests: [
        { id: "a", state: "done" },
        { id: "b", state: "failed" },
        { id: "c", state: "running" },
      ],
    });
    expect(items.get("b")).toEqual({ kind: "grouped" });
    expect(items.get("c")).toEqual({ kind: "grouped" });
  });

  it("keeps two quests apart when a word or another call came between", () => {
    expect(kinds([filing("a"), filing("b", "done", 1)])).toEqual([
      ["a", "quest"],
      ["b", "quest"],
    ]);
    expect(
      kinds([
        filing("a"),
        { id: "x", name: "quest_get", state: "done", run: 0 },
        filing("b"),
      ]),
    ).toEqual([
      ["a", "quest"],
      ["b", "quest"],
    ]);
  });

  it("draws a comment as one line, once it is there", () => {
    const comment = (state: JobChildCardStep["state"]) =>
      lore(
        "a",
        {
          tool: "quest_comment_add",
          entity: "quest",
          number: 6,
          excerpt: "Start it after #Q5.",
        },
        state,
      );
    expect(kinds([comment("done")])).toEqual([["a", "comment"]]);
    expect(kinds([comment("running")])).toEqual([]);
  });

  it("counts as written what Lore took, and nothing else", () => {
    const written = (steps: JobChildCardStep[]) =>
      [...JobLoreItems.map(steps).values()].flatMap((item) =>
        JobLoreItems.written(item),
      ).length;
    expect(
      written([filing("a"), filing("b", "failed"), filing("c", "running")]),
    ).toBe(1);
    expect(written([filing("a", "running")])).toBe(0);
    expect(written([filing("a", "failed")])).toBe(0);
    expect(written([filing("a")])).toBe(1);
  });

  it("says which call is being written, the last one only", () => {
    expect(JobLoreItems.writing([filing("a", "running")])).toBe("quest_create");
    expect(JobLoreItems.writing([filing("a")])).toBeUndefined();
    expect(
      JobLoreItems.writing([
        filing("a", "running"),
        { id: "x", name: "Bash", state: "running", run: 0 },
      ]),
    ).toBeUndefined();
  });
});
