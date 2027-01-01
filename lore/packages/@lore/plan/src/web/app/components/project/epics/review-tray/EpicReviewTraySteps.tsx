import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Check } from "lucide-react";

export interface EpicReviewTrayStepsProps {
  /**
   * One per open item, in the order they are asked.
   */
  steps: Array<{
    /**
     * The item's own number, which is not its position.
     */
    number: number;
    answered: boolean;
  }>;
  /**
   * The position of the item on screen.
   */
  current: number;
  onSelect: (number: number) => void;
  disabled?: boolean;
}

/**
 * The review tray's steps (#Q6831): one small button per open item, numbered
 * by position, checked once Submit would record an answer for it. Any of them
 * can be clicked, which `Stepper` keeps for the steps already done.
 */
const EpicReviewTraySteps = (props: EpicReviewTrayStepsProps) => {
  const { tr } = useI18n();
  return (
    <ol
      aria-label={tr("epic.review.tray.steps")}
      className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
    >
      {props.steps.map((step, index) => {
        const current = index === props.current;
        return (
          <li key={step.number}>
            <button
              type="button"
              disabled={props.disabled}
              data-testid={`epic-review-tray-step-${index + 1}`}
              data-answered={step.answered || undefined}
              aria-current={current ? "step" : undefined}
              aria-label={tr(
                step.answered
                  ? "epic.review.tray.step.answered"
                  : "epic.review.tray.step",
                { args: [String(index + 1), String(props.steps.length)] },
              )}
              onClick={() => props.onSelect(step.number)}
              className={cn(
                "focus-visible:ring-ring/50 flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-full border px-1.5 text-xs tabular-nums outline-none focus-visible:ring-[3px] disabled:opacity-60",
                current
                  ? "border-primary bg-hover font-medium"
                  : "text-muted-foreground hover:bg-hover-weak",
              )}
            >
              {index + 1}
              {step.answered && <Check aria-hidden className="size-3" />}
            </button>
          </li>
        );
      })}
    </ol>
  );
};

export default EpicReviewTraySteps;
