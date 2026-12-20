import type { TraceStepCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";
import { describe, expect, it } from "vitest";

import { JobPlan } from "./JobPlan.ts";

const todo = (id: string, card: TraceStepCard): JobChildCardStep => ({
  id,
  name: card.type === "todo" && card.todos ? "TodoWrite" : "TaskUpdate",
  state: "done",
  card,
});

describe("JobPlan (#Q5765)", () => {
  it("reads TodoWrite's last list", () => {
    const items = JobPlan.latest([
      todo("a", {
        type: "todo",
        todos: [{ content: "Add the route", status: "in_progress" }],
      }),
      { id: "b", name: "Bash", state: "done" },
      todo("c", {
        type: "todo",
        todos: [
          { content: "Add the route", status: "completed" },
          { content: "Write the spec", status: "pending" },
        ],
      }),
    ]);
    expect(items).toEqual([
      { content: "Add the route", status: "completed" },
      { content: "Write the spec", status: "pending" },
    ]);
  });

  it("folds the TaskCreate / TaskUpdate family in order", () => {
    const items = JobPlan.latest([
      todo("a", {
        type: "todo",
        task: { id: "1", content: "Add the route", status: "pending" },
      }),
      todo("b", {
        type: "todo",
        task: { id: "2", content: "Write the spec", status: "pending" },
      }),
      todo("c", {
        type: "todo",
        task: { id: "3", content: "Drop me", status: "pending" },
      }),
      todo("d", {
        type: "todo",
        task: { id: "1", status: "in_progress", activeForm: "Adding" },
      }),
      todo("e", { type: "todo", task: { id: "3", status: "deleted" } }),
    ]);
    expect(items).toEqual([
      {
        id: "1",
        content: "Add the route",
        status: "in_progress",
        activeForm: "Adding",
      },
      { id: "2", content: "Write the spec", status: "pending" },
    ]);
  });

  it("has no plan without a task list call", () => {
    expect(JobPlan.latest([{ id: "a", name: "Bash", state: "done" }])).toBe(
      undefined,
    );
  });
});
