import {
  Control,
  FormFieldLayoutProvider,
  FormFieldRequiredMarkerProvider,
} from "@alepha/ui/form";
import { SettingsSection } from "@alepha/ui/settings";
import type { FormModel } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type {
  CiPipelineForm,
  ciPipelineFormSchema,
} from "../ciPipelineFormSchema.ts";
import { CiDispatchInputsEditor } from "./CiDispatchInputsEditor.tsx";
import { CiEditorOutlineButton } from "./CiEditorOutlineButton.tsx";

export interface CiTriggersPaneProps {
  form: FormModel<typeof ciPipelineFormSchema>;
  values: CiPipelineForm;
  onOutline: () => void;
}

/**
 * What starts the pipeline (#Q6208): a switch per trigger, its filters under
 * it once it is on, and the inputs of a manual run.
 */
export const CiTriggersPane = (props: CiTriggersPaneProps) => {
  const { tr } = useI18n();
  const { input } = props.form;
  const { values } = props;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
      <div className="mx-auto flex max-w-4xl flex-col gap-3">
        <div className="flex items-center gap-2">
          <CiEditorOutlineButton onClick={props.onOutline} />
          <h2 className="text-sm font-medium">
            {tr("code.ci.editor.triggers")}
          </h2>
        </div>
        <FormFieldLayoutProvider value="row">
          {/* An empty list is a choice too: every branch, path or tag. */}
          <FormFieldRequiredMarkerProvider value={false}>
            <SettingsSection>
              <Control
                input={input.push}
                switch
                label={tr("code.ci.trigger.push")}
              />
              {values.push && (
                <>
                  <Control
                    input={input.pushBranches}
                    icon={null}
                    label={tr("code.ci.editor.branches")}
                    description={tr("code.ci.editor.branches.desc")}
                    placeholder={tr("code.ci.editor.allBranches")}
                    triggerClassName="w-full sm:w-64"
                    createNewEntry
                  />
                  <Control
                    input={input.pushPaths}
                    icon={null}
                    label={tr("code.ci.editor.paths")}
                    description={tr("code.ci.editor.paths.desc")}
                    placeholder={tr("code.ci.editor.allPaths")}
                    triggerClassName="w-full sm:w-64"
                    createNewEntry
                  />
                </>
              )}
              <Control
                input={input.tag}
                switch
                label={tr("code.ci.trigger.tag")}
              />
              {values.tag && (
                <Control
                  input={input.tagPatterns}
                  icon={null}
                  label={tr("code.ci.editor.tags")}
                  description={tr("code.ci.editor.tags.desc")}
                  placeholder={tr("code.ci.editor.allTags")}
                  triggerClassName="w-full sm:w-64"
                  createNewEntry
                />
              )}
              <Control
                input={input.schedule}
                switch
                label={tr("code.ci.trigger.schedule")}
                description={tr("code.ci.editor.schedule.desc")}
              />
              {values.schedule && (
                <>
                  <Control
                    input={input.scheduleCron}
                    icon={null}
                    label={tr("code.ci.editor.cron")}
                    description={tr("code.ci.editor.cron.desc")}
                    placeholder="0 3 * * *"
                  />
                  <Control
                    input={input.scheduleSkipUnchanged}
                    switch
                    label={tr("code.ci.editor.skipUnchanged")}
                    description={tr("code.ci.editor.skipUnchanged.desc")}
                  />
                </>
              )}
              <Control
                input={input.pullRequest}
                switch
                label={tr("code.ci.trigger.pullRequest")}
                description={tr("code.ci.editor.pullRequest.desc")}
              />
              <Control
                input={input.dispatch}
                switch
                label={tr("code.ci.trigger.dispatch")}
                description={tr("code.ci.editor.dispatch.desc")}
              />
            </SettingsSection>
          </FormFieldRequiredMarkerProvider>
        </FormFieldLayoutProvider>
        {values.dispatch && (
          <CiDispatchInputsEditor
            root={input.dispatchInputs}
            items={values.dispatchInputs ?? []}
          />
        )}
      </div>
    </div>
  );
};
