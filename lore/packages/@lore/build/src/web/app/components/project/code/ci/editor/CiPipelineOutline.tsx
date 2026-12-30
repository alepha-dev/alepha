import { Button, cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Box, Plus, Zap } from "lucide-react";
import type { ReactNode } from "react";

import type { CiPipelineForm } from "../ciPipelineFormSchema.ts";
import {
  type CiEditorNode,
  ciEditorNodeKey,
  ciEditorNodeOf,
} from "./ciEditorNodes.ts";

export interface CiPipelineOutlineProps {
  values: CiPipelineForm;
  /**
   * The form's errors by path: an item that holds one is marked.
   */
  errors: Readonly<Record<string, string>>;
  selected: CiEditorNode;
  onSelect: (node: CiEditorNode) => void;
  onAddStep: (job: number) => void;
  onAddJob: () => void;
  className?: string;
}

/**
 * The whole pipeline on one side of its editor (#Q6208): what starts it, then
 * each job with its steps in order.
 */
export const CiPipelineOutline = (props: CiPipelineOutlineProps) => {
  const { tr } = useI18n();
  const { values } = props;
  const selected = ciEditorNodeKey(props.selected);
  const inError = new Set(
    Object.keys(props.errors).flatMap((path) => {
      const node = ciEditorNodeOf(path);
      return node ? ciEditorNodeKey(node) : [];
    }),
  );
  const triggers = [
    values.push && tr("code.ci.trigger.push"),
    values.tag && tr("code.ci.trigger.tag"),
    values.schedule && tr("code.ci.trigger.schedule"),
    values.pullRequest && tr("code.ci.trigger.pullRequest"),
    values.dispatch && tr("code.ci.trigger.dispatch"),
  ].filter(Boolean);

  const row = (
    node: CiEditorNode,
    parts: { lead: ReactNode; label: string; aside?: string; step?: boolean },
  ) => {
    const key = ciEditorNodeKey(node);
    return (
      <button
        key={key}
        type="button"
        aria-current={key === selected ? "true" : undefined}
        onClick={() => props.onSelect(node)}
        className={cn(
          "focus-visible:ring-ring/50 flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm outline-none focus-visible:ring-2 md:py-1.5",
          key === selected ? "bg-hover" : "hover:bg-hover-weak",
          !parts.step && "font-medium",
        )}
      >
        {parts.lead}
        <span className="min-w-0 flex-1 truncate">{parts.label}</span>
        {inError.has(key) && (
          <span
            role="img"
            aria-label={tr("code.ci.editor.hasError")}
            className="bg-danger size-2 shrink-0 rounded-full"
          />
        )}
        {parts.aside && (
          <span className="text-muted-foreground max-w-36 truncate text-xs font-normal">
            {parts.aside}
          </span>
        )}
      </button>
    );
  };

  return (
    <nav
      aria-label={tr("code.ci.editor.outline")}
      className={cn(
        "bg-muted/20 flex min-h-0 w-full shrink-0 flex-col overflow-y-auto p-2 md:w-72 md:border-r",
        props.className,
      )}
    >
      {row(
        { kind: "triggers" },
        {
          lead: <Zap className="text-muted-foreground size-4 shrink-0" />,
          label: tr("code.ci.editor.triggers"),
          aside: triggers.join(", ") || tr("code.ci.editor.noTriggers"),
        },
      )}
      {(values.jobs ?? []).map((job, index) => (
        <div
          // An index: an item is known by its place, which is what a
          // selection and an error's path name too.
          key={index}
          className="mt-2 flex flex-col border-t pt-2"
        >
          {row(
            { kind: "job", job: index },
            {
              lead: <Box className="text-muted-foreground size-4 shrink-0" />,
              label: job.name || job.key || tr("code.ci.editor.unnamed"),
              aside: job.timeoutMinutes
                ? tr("code.ci.editor.minutes", {
                    args: [String(job.timeoutMinutes)],
                  })
                : undefined,
            },
          )}
          {job.steps.map((step, at) =>
            row(
              { kind: "step", job: index, step: at },
              {
                step: true,
                lead: (
                  <span className="text-muted-foreground w-5 shrink-0 text-right text-xs tabular-nums">
                    {at + 1}
                  </span>
                ),
                label: step.name || tr("code.ci.editor.unnamed"),
              },
            ),
          )}
          <Button
            type="button"
            variant="minimal"
            size="sm"
            className="ml-3 self-start"
            disabled={job.steps.length >= 30}
            onClick={() => props.onAddStep(index)}
          >
            <Plus />
            {tr("code.ci.editor.addStep")}
          </Button>
        </div>
      ))}
      <div className="mt-2 border-t pt-2">
        <Button
          type="button"
          variant="minimal"
          size="sm"
          disabled={(values.jobs ?? []).length >= 20}
          onClick={props.onAddJob}
        >
          <Plus />
          {tr("code.ci.editor.addJob")}
        </Button>
      </div>
    </nav>
  );
};
