import { Button, useToast } from "@alepha/ui";
import { AutoForm } from "@alepha/ui/form";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useQueryClient, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { ArrowLeft, Sparkles } from "lucide-react";
import { useState } from "react";

import type { CiPipelineController } from "../../../../../api/controllers/CiPipelineController.ts";
import type { CiSecretController } from "../../../../../api/controllers/CiSecretController.ts";
import type { CiPipelinePreset } from "../../../../../api/schemas/ciPipelinePresetSchema.ts";
import type { CiPipeline } from "../../../../../api/schemas/ciPipelineSchema.ts";
import {
  type CiPipelineDefinition,
  fromCiPipelineForm,
  NEW_CI_PIPELINE,
  toCiPipelineForm,
} from "../code/ci/ciPipelineForm.ts";
import { ciPipelineFormSchema } from "../code/ci/ciPipelineFormSchema.ts";
import { useUnsavedChangesGuard } from "../code/ci/useUnsavedChangesGuard.ts";

export interface ProjectSettingsPipelineEditorPageProps {
  projectId: number;
  /**
   * The pipeline to edit; none on the page that creates one.
   */
  pipeline?: CiPipeline;
}

const itemText = (value: unknown, ...fields: string[]): string | undefined => {
  const item = (value ?? {}) as Record<string, unknown>;
  for (const field of fields) {
    const text = item[field];
    if (typeof text === "string" && text.trim()) return text;
  }
  return undefined;
};

/**
 * Creates or edits a DB-defined CI pipeline (`code_ci_pipelines`, #E231,
 * #Q6129) on a page of its own: `/<project>/settings/pipelines/new` and
 * `/<project>/settings/pipelines/edit/<slug>`.
 */
const ProjectSettingsPipelineEditorPage = (
  props: ProjectSettingsPipelineEditorPageProps,
) => {
  const { tr } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const pipelineApi = useClient<CiPipelineController>();
  const secretApi = useClient<CiSecretController>();
  const [project] = useStore(currentProjectAtom);
  const projectId = props.projectId;
  const projectSlug = project?.slug ?? "";
  const editing = props.pipeline;

  const [source, setSource] = useState<CiPipelineDefinition>(
    editing ?? NEW_CI_PIPELINE,
  );

  const backToList = () =>
    router.push("projectSettingsPipelines", { params: { projectSlug } });

  const form = useForm({
    schema: ciPipelineFormSchema,
    initialValues: toCiPipelineForm(source),
    handler: async (values) => {
      const { slug, ...definition } = fromCiPipelineForm(values, source, {
        duplicateJob: (key) =>
          tr("code.ci.editor.duplicateJob", { args: [key] }),
        duplicateService: (name) =>
          tr("code.ci.editor.duplicateService", { args: [name] }),
        envLine: (line) => tr("code.ci.editor.envLine", { args: [line] }),
      });
      if (editing) {
        await pipelineApi.updateCiPipeline({
          params: { projectId, pipelineSlug: editing.slug },
          body: definition,
        });
      } else {
        await pipelineApi.createCiPipeline({
          params: { projectId },
          body: { slug, ...definition },
        });
      }
      queryClient.invalidate(["ci-pipelines", projectId]);
      toast.success(
        tr(editing ? "code.ci.editor.updated" : "code.ci.editor.created", {
          args: [definition.name],
        }),
      );
      guard.release();
      await backToList();
    },
  });

  const guard = useUnsavedChangesGuard(() => form.hasUnsavedValues());

  const presetsQuery = useQuery(
    {
      key: ["ci-pipeline-presets", projectId],
      enabled: !editing,
      handler: () =>
        pipelineApi.listCiPipelinePresets({ params: { projectId } }),
      onError: () => {},
    },
    [projectId, editing],
  );

  const secretsQuery = useQuery(
    {
      key: ["ci-secrets", projectId],
      // Only who manages the secrets may list them; anybody else types the
      // name.
      enabled: project ? canInProject(project, "ci:secrets") : false,
      handler: () => secretApi.listCiSecrets({ params: { projectId } }),
      onError: () => {},
    },
    [projectId],
  );

  const applyPreset = async (preset: CiPipelinePreset) => {
    if (!(await guard.confirm())) return;
    const next = { ...preset, enabled: true };
    setSource(next);
    // Written here, not left to `initialValues`: the preset already applied
    // gives the same ones again, and the edits made since would stay.
    form.setInitialValues(toCiPipelineForm(next));
    form.clearErrors();
  };

  const values = useFormValues(form);
  const jobs = (values.jobs ?? []) as Array<{ key?: string }>;
  const jobKeys = [...new Set(jobs.flatMap((job) => job.key || []))];
  const secretNames = (secretsQuery.data?.secrets ?? []).map((it) => it.name);
  const presets = presetsQuery.data?.presets ?? [];

  return (
    <div
      className="mx-auto flex w-full max-w-4xl flex-col gap-4"
      data-testid="settings-pipeline-editor"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="icon"
          variant="minimal"
          aria-label={tr("code.ci.editor.back")}
          title={tr("code.ci.editor.back")}
          href={router.path("projectSettingsPipelines", {
            params: { projectSlug },
          })}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">
          {editing
            ? tr("code.ci.editor.editTitle", { args: [editing.name] })
            : tr("code.ci.editor.createTitle")}
        </h2>
        {presets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <Sparkles className="size-3.5" />
              {tr("code.ci.editor.presets")}
            </span>
            {presets.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                size="sm"
                variant="outlined"
                title={preset.description}
                onClick={() => void applyPreset(preset)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        )}
      </div>

      <AutoForm
        form={form}
        i18nPrefix="code.ci.editor.field"
        submitLabel={
          editing ? tr("code.ci.editor.save") : tr("code.ci.editor.create")
        }
        disabledIfPristine={Boolean(editing)}
        onCancel={() => void backToList()}
        groups={[
          {
            title: tr("code.ci.editor.general"),
            fields: [
              { name: "name", width: 50 },
              { name: "slug", width: 50, disabled: Boolean(editing) },
              { name: "enabled", width: 100, switch: true },
            ],
          },
          {
            title: tr("code.ci.editor.triggers"),
            fields: [
              { name: "pullRequest", width: 50, switch: true },
              { name: "dispatch", width: 50, switch: true },
              { name: "push", width: 100, switch: true },
              ...(values.push
                ? [
                    {
                      name: "pushBranches",
                      width: 50 as const,
                      createNewEntry: true,
                      placeholder: tr("code.ci.editor.allBranches"),
                    },
                    {
                      name: "pushPaths",
                      width: 50 as const,
                      createNewEntry: true,
                      placeholder: tr("code.ci.editor.allPaths"),
                    },
                  ]
                : []),
              { name: "tag", width: 100, switch: true },
              ...(values.tag
                ? [
                    {
                      name: "tagPatterns",
                      width: 50 as const,
                      createNewEntry: true,
                      placeholder: tr("code.ci.editor.allTags"),
                    },
                  ]
                : []),
            ],
          },
          { fields: ["jobs"] },
        ]}
        fields={{
          jobs: {
            arrayProps: {
              columns: 2,
              addLabel: tr("code.ci.editor.addJob"),
              renderTabName: (index, value) =>
                itemText(value, "name", "key") ??
                tr("code.ci.editor.jobNumber", { args: [String(index + 1)] }),
              controlProps: {
                needs: { items: jobKeys, createNewEntry: true },
                secrets: { items: secretNames, createNewEntry: true },
                cache: { createNewEntry: true },
                env: {
                  area: true,
                  width: 100,
                  rows: 2,
                  placeholder: "NODE_ENV=test",
                  inputProps: { className: "font-mono text-xs" },
                },
                steps: {
                  arrayProps: {
                    columns: 2,
                    addLabel: tr("code.ci.editor.addStep"),
                    renderTabName: (index, value) =>
                      itemText(value, "name") ??
                      tr("code.ci.editor.stepNumber", {
                        args: [String(index + 1)],
                      }),
                    controlProps: {
                      workingDirectory: { width: 50 },
                      run: {
                        area: true,
                        width: 100,
                        rows: 3,
                        inputProps: { className: "font-mono text-xs" },
                      },
                      env: {
                        area: true,
                        rows: 1,
                        width: 50,
                        placeholder: "NODE_ENV=test",
                        inputProps: { className: "font-mono text-xs" },
                      },
                    },
                  },
                },
                services: {
                  arrayProps: {
                    columns: 2,
                    addLabel: tr("code.ci.editor.addService"),
                    controlProps: {
                      name: { placeholder: "postgres" },
                      image: { placeholder: "postgres:17" },
                      ports: { createNewEntry: true, placeholder: "5432" },
                      env: {
                        area: true,
                        rows: 1,
                        width: 50,
                        placeholder: "POSTGRES_PASSWORD=test",
                        inputProps: { className: "font-mono text-xs" },
                      },
                    },
                  },
                },
              },
            },
          },
        }}
      />
    </div>
  );
};

export default ProjectSettingsPipelineEditorPage;
