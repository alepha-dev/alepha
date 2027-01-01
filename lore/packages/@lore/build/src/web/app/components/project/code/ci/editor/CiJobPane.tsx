import { Button, CardContent } from "@alepha/ui";
import { FormFieldLayoutProvider } from "@alepha/ui/form";
import { SettingsSection } from "@alepha/ui/settings";
import type { BaseInputField } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Plus, Trash2 } from "lucide-react";
import { useRef } from "react";

import {
  type CiJobForm,
  ciJobFormSchema,
  ciServiceFormSchema,
} from "../ciPipelineFormSchema.ts";
import { CiEditorField } from "./CiEditorField.tsx";
import { CiEditorItemBar } from "./CiEditorItemBar.tsx";
import { needableJobs, renamedNeeds } from "./ciEditorNodes.ts";

export interface CiJobPaneProps {
  root: BaseInputField;
  job: number;
  jobs: CiJobForm[];
  secretNames: string[];
  /**
   * The slugs of the project's machines, empty for a reader who may not list
   * them.
   */
  machines: string[];
  onChange: (jobs: CiJobForm[]) => void;
  onOutline: () => void;
  onMove: (to: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/**
 * One job's settings, a row each, then the services started beside it
 * (#Q6208). Its steps are in the outline.
 */
export const CiJobPane = (props: CiJobPaneProps) => {
  const { tr } = useI18n();
  const job = props.jobs[props.job]!;
  const services = job.services ?? [];
  const field = { root: props.root, at: [props.job], schema: ciJobFormSchema };
  const keyBefore = useRef(job.key);
  const setServices = (next: CiJobForm["services"]) =>
    props.onChange(
      props.jobs.map((it, index) =>
        index === props.job ? { ...it, services: next } : it,
      ),
    );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <CiEditorItemBar
          index={props.job}
          count={props.jobs.length}
          max={20}
          onOutline={props.onOutline}
          onMove={props.onMove}
          onDuplicate={props.onDuplicate}
          onDelete={props.onDelete}
        >
          <div
            onFocus={() => {
              keyBefore.current = job.key;
            }}
            onBlur={() => {
              const next = renamedNeeds(props.jobs, keyBefore.current, job.key);
              if (next !== props.jobs) props.onChange(next);
            }}
          >
            <CiEditorField
              {...field}
              name="key"
              label=""
              placeholder={tr("code.ci.editor.jobKey")}
              inputProps={{
                "aria-label": tr("code.ci.editor.jobKey"),
                className: "font-mono",
              }}
            />
          </div>
        </CiEditorItemBar>
        <FormFieldLayoutProvider value="row">
          <SettingsSection>
            <CiEditorField
              {...field}
              name="name"
              label={tr("code.ci.editor.displayName")}
              placeholder={job.key}
            />
            <CiEditorField
              {...field}
              name="needs"
              label={tr("code.ci.editor.needs")}
              description={tr("code.ci.editor.needs.desc")}
              triggerClassName="w-full sm:w-64"
              items={[
                ...new Set([
                  ...needableJobs(props.jobs, props.job),
                  ...(job.needs ?? []),
                ]),
              ]}
            />
            <CiEditorField
              {...field}
              name="timeoutMinutes"
              label={tr("code.ci.editor.timeout")}
            />
            <CiEditorField
              {...field}
              name="secrets"
              label={tr("code.ci.editor.secrets")}
              items={props.secretNames}
              triggerClassName="w-full sm:w-64"
              createNewEntry
            />
            <CiEditorField
              {...field}
              name="cache"
              label={tr("code.ci.editor.cache")}
              description={tr("code.ci.editor.cache.desc")}
              triggerClassName="w-full sm:w-64"
              createNewEntry
            />
            <CiEditorField
              {...field}
              name="machine"
              label={tr("code.ci.editor.machine")}
              description={tr("code.ci.editor.machine.desc")}
              placeholder={tr("code.ci.editor.machine.any")}
              triggerClassName="w-full sm:w-64"
              clearable
              items={[
                ...new Set([
                  ...props.machines,
                  ...(job.machine ? [job.machine] : []),
                ]),
              ]}
            />
            <CiEditorField
              {...field}
              name="docker"
              switch
              label={tr("code.ci.editor.docker")}
              description={tr("code.ci.editor.docker.desc")}
            />
            <CiEditorField
              {...field}
              name="exclusive"
              switch
              label={tr("code.ci.editor.exclusive")}
              description={tr("code.ci.editor.exclusive.desc")}
            />
            <CiEditorField
              {...field}
              name="env"
              area
              rows={3}
              label={tr("code.ci.editor.environment")}
              placeholder="NODE_ENV=test"
              inputProps={{ className: "font-mono sm:w-96 md:text-xs" }}
            />
          </SettingsSection>
        </FormFieldLayoutProvider>
        <SettingsSection title={tr("code.ci.editor.services")}>
          {services.map((service, index) => {
            const at = {
              root: props.root,
              at: [props.job, "services", index],
              schema: ciServiceFormSchema,
            };
            return (
              <CardContent
                // An index: a row has no other identity, and its fields read
                // the value at their path.
                key={index}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 py-3"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <CiEditorField
                    {...at}
                    name="name"
                    label={tr("code.ci.editor.name")}
                    placeholder="postgres"
                  />
                  <CiEditorField
                    {...at}
                    name="image"
                    label={tr("code.ci.editor.image")}
                    placeholder="postgres:17"
                  />
                  <CiEditorField
                    {...at}
                    name="ports"
                    label={tr("code.ci.editor.ports")}
                    createNewEntry
                  />
                  <CiEditorField
                    {...at}
                    name="env"
                    area
                    rows={1}
                    label={tr("code.ci.editor.environment")}
                    placeholder="POSTGRES_PASSWORD=test"
                    inputProps={{ className: "font-mono md:text-xs" }}
                  />
                </div>
                <Button
                  type="button"
                  variant="minimal"
                  size="icon-sm"
                  aria-label={`${tr("code.ci.editor.delete")} ${service.name}`}
                  onClick={() =>
                    setServices(services.filter((_, it) => it !== index))
                  }
                >
                  <Trash2 />
                </Button>
              </CardContent>
            );
          })}
          <CardContent className="px-3 py-2">
            <Button
              type="button"
              variant="minimal"
              size="sm"
              disabled={services.length >= 8}
              onClick={() =>
                setServices([...services, { name: "", image: "", ports: [] }])
              }
            >
              <Plus />
              {tr("code.ci.editor.addService")}
            </Button>
          </CardContent>
        </SettingsSection>
      </div>
    </div>
  );
};
