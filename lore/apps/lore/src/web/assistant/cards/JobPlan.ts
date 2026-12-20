import type { TraceStepCard, TraceTodoItem } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";

/**
 * One step of a job's plan, as its card draws it.
 */
export interface JobPlanItem extends TraceTodoItem {
  /**
   * The task's id, for the `TaskCreate` / `TaskUpdate` family.
   */
  id?: string;
}

/**
 * The harness's task list as it stands after a session's calls (#E245,
 * #Q5765): TodoWrite rewrites the whole list, so its last call is the
 * list; the `TaskCreate` / `TaskUpdate` family changes one task per call,
 * so the list is folded from them in order.
 */
export class JobPlan {
  public static latest(
    steps: ReadonlyArray<JobChildCardStep>,
  ): JobPlanItem[] | undefined {
    let items: JobPlanItem[] | undefined;
    for (const step of steps) {
      const card = step.card as TraceStepCard | undefined;
      if (card?.type !== "todo") continue;
      if (card.todos) {
        items = card.todos.map((todo) => ({ ...todo }));
        continue;
      }
      const task = card.task;
      if (!task) continue;
      items = items ? items.slice() : [];
      const index = task.id
        ? items.findIndex((item) => item.id === task.id)
        : -1;
      if (index < 0) {
        if (!task.content || task.status === "deleted") continue;
        items.push({
          ...(task.id ? { id: task.id } : {}),
          content: task.content,
          status: task.status ?? "pending",
          ...(task.activeForm ? { activeForm: task.activeForm } : {}),
        });
        continue;
      }
      if (task.status === "deleted") {
        items.splice(index, 1);
        continue;
      }
      items[index] = {
        ...items[index]!,
        ...(task.content ? { content: task.content } : {}),
        ...(task.activeForm ? { activeForm: task.activeForm } : {}),
        ...(task.status ? { status: task.status } : {}),
      };
    }
    return items;
  }
}
