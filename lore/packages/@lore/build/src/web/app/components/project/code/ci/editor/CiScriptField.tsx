import { cn } from "@alepha/ui";
import { useAlepha } from "alepha/react";
import {
  type BaseInputField,
  useFieldValue,
  useFormState,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import { ciStepFormSchema } from "../ciPipelineFormSchema.ts";
import { ciEditorInput } from "./CiEditorField.tsx";

export interface CiScriptFieldProps {
  root: BaseInputField;
  job: number;
  step: number;
}

/**
 * A step's shell script (#Q6208): every line numbered and unwrapped, over the
 * height the page has. The text area is as tall as its text and its frame
 * scrolls, so the numbers need no script to follow it.
 */
export const CiScriptField = (props: CiScriptFieldProps) => {
  const alepha = useAlepha();
  const { tr } = useI18n();
  const input = ciEditorInput(alepha, {
    root: props.root,
    at: [props.job, "steps", props.step],
    schema: ciStepFormSchema,
    name: "run",
  });
  const [value, setValue] = useFieldValue(input);
  const { error } = useFormState({ form: input.form, path: input.path }, [
    "error",
  ]);
  const text = String(value ?? "");
  const lines = text.split("\n").length;
  const errorId = `${input.props.id}-error`;
  // 16px on a phone, or iOS zooms in when the field takes the focus.
  const type = "font-mono text-base/6 md:text-[13px]/5";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div
        className={cn(
          "bg-muted/30 focus-within:ring-ring/40 min-h-40 flex-1 overflow-y-auto rounded-md border focus-within:ring-2",
          error && "border-danger",
        )}
      >
        <div className="flex min-h-full items-stretch">
          <pre
            aria-hidden
            className={cn(
              type,
              "bg-muted/60 text-muted-foreground shrink-0 border-r px-2.5 py-3 text-right select-none",
            )}
          >
            {Array.from({ length: lines }, (_, index) => index + 1).join("\n")}
          </pre>
          <textarea
            id={input.props.id}
            name={input.props.name}
            aria-label={tr("code.ci.editor.script")}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={cn(
              type,
              "min-w-0 flex-1 resize-none overflow-x-auto overflow-y-hidden bg-transparent px-3 py-3 whitespace-pre outline-none disabled:opacity-50",
            )}
            rows={lines}
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            value={text}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-danger-text text-xs">
          {error.message}
        </p>
      )}
    </div>
  );
};
