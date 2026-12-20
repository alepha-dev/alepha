import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  ListChecks,
} from "lucide-react";
import { useState } from "react";

import type { JobPlanItem } from "./JobPlan.ts";

export interface JobPlanCardProps {
  items: JobPlanItem[];
  /**
   * The quest's objectives, when the job works a quest.
   */
  objectives?: { done: number; total: number };
}

/**
 * The harness's task list as one live checklist (#E245, #Q5765): "Plan",
 * how many steps are done, the quest's objectives, a thin progress bar,
 * then the steps: done struck through, the active one highlighted with its
 * `activeForm`, the pending ones as empty rings. Collapses to its header
 * once every step is done.
 */
const JobPlanCard = (props: JobPlanCardProps) => {
  const { tr } = useI18n();
  const total = props.items.length;
  const done = props.items.filter((item) => item.status === "completed").length;
  const allDone = total > 0 && done === total;
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const expanded = open ?? !allDone;

  return (
    <div
      data-testid="job-plan-card"
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <button
        type="button"
        data-testid="job-plan-toggle"
        aria-expanded={expanded}
        onClick={() => setOpen(!expanded)}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
      >
        {expanded ? (
          <ChevronDown className="text-muted-foreground size-3.5 shrink-0" />
        ) : (
          <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
        )}
        <ListChecks
          aria-hidden="true"
          className="text-muted-foreground size-3.5 shrink-0"
        />
        <span className="font-medium">{tr("assistant.card.plan.title")}</span>
        <span data-testid="job-plan-count" className="text-muted-foreground">
          {tr("assistant.card.plan.count", {
            args: [String(done), String(total)],
          })}
        </span>
        {props.objectives && (
          <span
            data-testid="job-plan-objectives"
            className="text-muted-foreground ms-auto shrink-0"
          >
            {tr("assistant.card.plan.objectives", {
              args: [
                String(props.objectives.done),
                String(props.objectives.total),
              ],
            })}
          </span>
        )}
      </button>
      {expanded && (
        <div className="px-2.5 pb-2">
          <div className="bg-muted-foreground/15 h-1 overflow-hidden rounded-full">
            <div
              data-testid="job-plan-progress"
              className="bg-success h-full rounded-full transition-[width]"
              style={{ width: `${total ? (done / total) * 100 : 0}%` }}
            />
          </div>
        </div>
      )}
      {expanded && (
        <ol className="border-border border-t py-1">
          {props.items.map((item, index) => {
            const state =
              item.status === "completed"
                ? "done"
                : item.status === "in_progress"
                  ? "active"
                  : "pending";
            return (
              <li
                // A task list's items have no id but their place.
                key={item.id ?? index}
                data-testid="job-plan-step"
                data-state={state}
                className={cn(
                  "flex items-center gap-2 px-2.5 py-1",
                  state === "active" && "bg-primary/5",
                )}
              >
                {state === "done" ? (
                  <CircleCheck
                    aria-hidden="true"
                    className="fill-success text-card size-4 shrink-0"
                  />
                ) : state === "active" ? (
                  <CircleDot
                    aria-hidden="true"
                    className="text-primary size-4 shrink-0"
                  />
                ) : (
                  <Circle
                    aria-hidden="true"
                    className="text-muted-foreground/60 size-4 shrink-0"
                  />
                )}
                <span
                  className={cn(
                    "min-w-0",
                    state === "done" && "text-muted-foreground line-through",
                    state === "active" && "text-foreground font-medium",
                    state === "pending" && "text-foreground/80",
                  )}
                >
                  {state === "active" && item.activeForm
                    ? item.activeForm
                    : item.content}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
};

export default JobPlanCard;
