import { Button } from "@alepha/ui";
import type { BaseInputField } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Plus } from "lucide-react";
import { useState } from "react";

import { type CiStepForm, ciStepFormSchema } from "../ciPipelineFormSchema.ts";
import { CiEditorField } from "./CiEditorField.tsx";
import { CiEditorItemBar } from "./CiEditorItemBar.tsx";
import { CiScriptField } from "./CiScriptField.tsx";

export interface CiStepPaneProps {
  root: BaseInputField;
  job: number;
  step: number;
  value: CiStepForm;
  count: number;
  onOutline: () => void;
  onMove: (to: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/**
 * One step (#Q6208): its script takes the height left, its settings a line.
 */
export const CiStepPane = (props: CiStepPaneProps) => {
  const { tr } = useI18n();
  const [showEnv, setShowEnv] = useState(Boolean(props.value.env));
  const field = {
    root: props.root,
    at: [props.job, "steps", props.step],
    schema: ciStepFormSchema,
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 md:p-4">
      <CiEditorItemBar
        index={props.step}
        count={props.count}
        max={30}
        onOutline={props.onOutline}
        onMove={props.onMove}
        onDuplicate={props.onDuplicate}
        onDelete={props.onDelete}
      >
        <CiEditorField
          {...field}
          name="name"
          label=""
          placeholder={tr("code.ci.editor.stepName")}
          inputProps={{ "aria-label": tr("code.ci.editor.stepName") }}
        />
      </CiEditorItemBar>
      <CiScriptField root={props.root} job={props.job} step={props.step} />
      <div className="grid shrink-0 grid-cols-2 items-end gap-3 md:grid-cols-[16rem_10rem_auto]">
        <CiEditorField
          {...field}
          name="workingDirectory"
          label={tr("code.ci.editor.folder")}
          placeholder="/"
          inputProps={{ className: "font-mono" }}
        />
        <CiEditorField
          {...field}
          name="timeoutMinutes"
          label={tr("code.ci.editor.timeout")}
        />
        {!showEnv && (
          <Button
            type="button"
            variant="outlined"
            className="col-span-2 justify-self-start md:col-span-1"
            onClick={() => setShowEnv(true)}
          >
            <Plus />
            {tr("code.ci.editor.environment")}
          </Button>
        )}
      </div>
      {showEnv && (
        <CiEditorField
          {...field}
          name="env"
          area
          rows={3}
          label={tr("code.ci.editor.environment")}
          placeholder="NODE_ENV=test"
          inputProps={{ className: "font-mono md:text-xs" }}
        />
      )}
    </div>
  );
};
