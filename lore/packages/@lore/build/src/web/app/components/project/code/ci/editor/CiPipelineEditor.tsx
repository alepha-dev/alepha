import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import type { ProjectMachineController } from "@lore/core/api";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import {
  useClient,
  useEvents,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { ArrowLeft, Play, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { CiPipelineController } from "../../../../../../../api/controllers/CiPipelineController.ts";
import type { CiSecretController } from "../../../../../../../api/controllers/CiSecretController.ts";
import type { CodeBrowserController } from "../../../../../../../api/controllers/CodeBrowserController.ts";
import type { CiPipelinePreset } from "../../../../../../../api/schemas/ciPipelinePresetSchema.ts";
import type { CiPipeline } from "../../../../../../../api/schemas/ciPipelineSchema.ts";
import { CiDispatchDialog } from "../CiDispatchDialog.tsx";
import {
  type CiPipelineDefinition,
  fromCiPipelineForm,
  NEW_CI_PIPELINE,
  toCiPipelineForm,
} from "../ciPipelineForm.ts";
import {
  type CiJobForm,
  type CiPipelineForm,
  ciPipelineFormSchema,
} from "../ciPipelineFormSchema.ts";
import { useUnsavedChangesGuard } from "../useUnsavedChangesGuard.ts";
import {
  type CiEditorNode,
  ciEditorNodeKey,
  ciEditorNodeOf,
  freeJobKey,
  inserted,
  moved,
  newJob,
  newStep,
  removedJob,
} from "./ciEditorNodes.ts";
import { CiJobPane } from "./CiJobPane.tsx";
import { CiPipelineOutline } from "./CiPipelineOutline.tsx";
import { CiStepPane } from "./CiStepPane.tsx";
import { CiTriggersPane } from "./CiTriggersPane.tsx";

export interface CiPipelineEditorProps {
  projectId: number;
  /**
   * The pipeline to edit; none on the page that creates one.
   */
  pipeline?: CiPipeline;
}

/**
 * Creates or edits a DB-defined CI pipeline (`code_ci_pipelines`, #E231,
 * #Q6129, #Q6208) on a page of its own: `/<project>/settings/pipelines/new`
 * and `/<project>/settings/pipelines/edit/<slug>`. An outline of the pipeline
 * on one side, the item picked in it on the other.
 */
export const CiPipelineEditor = (props: CiPipelineEditorProps) => {
  const { tr } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const pipelineApi = useClient<CiPipelineController>();
  const secretApi = useClient<CiSecretController>();
  const codeApi = useClient<CodeBrowserController>();
  const machineApi = useClient<ProjectMachineController>();
  const [project] = useStore(currentProjectAtom);
  const projectId = props.projectId;
  const projectSlug = project?.slug ?? "";

  // The pipeline as last saved, which is what a run started here runs.
  const [saved, setSaved] = useState(props.pipeline);
  const [source, setSource] = useState<CiPipelineDefinition>(
    props.pipeline ?? NEW_CI_PIPELINE,
  );
  const [selected, setSelected] = useState<CiEditorNode>({
    kind: "step",
    job: 0,
    step: 0,
  });
  // A phone shows the outline or an item, never both.
  const [itemOpen, setItemOpen] = useState(false);
  // Counts the writes that move items: the fields of the pane read their value
  // again, since another item may now be at the same place.
  const [revision, setRevision] = useState(0);
  const [running, setRunning] = useState(false);
  // From the request that creates the pipeline until the page that edits it
  // takes this one's place, seconds later on a slow device: what was typed in
  // between was in neither, and nothing said so (#Q6260).
  const [creating, setCreating] = useState(false);
  // A field disabled while it has the focus loses it: given back with the form
  // when the creation is refused, unless the reader went elsewhere.
  const focused = useRef<Element>(null);
  useEffect(() => {
    if (creating) return;
    const field = focused.current;
    focused.current = null;
    if (
      field instanceof HTMLElement &&
      document.activeElement === document.body
    ) {
      field.focus();
    }
  }, [creating]);

  const form = useForm({
    schema: ciPipelineFormSchema,
    initialValues: toCiPipelineForm(source),
    handler: async (values) => {
      const { slug, ...definition } = fromCiPipelineForm(values, {
        duplicateJob: (key) =>
          tr("code.ci.editor.duplicateJob", { args: [key] }),
        duplicateService: (name) =>
          tr("code.ci.editor.duplicateService", { args: [name] }),
        envLine: (line) => tr("code.ci.editor.envLine", { args: [line] }),
        noTrigger: () => tr("code.ci.editor.needsTrigger"),
        scheduleCron: () => tr("code.ci.editor.cronFields"),
        exclusiveMachine: () => tr("code.ci.editor.exclusive.noMachine"),
        unknownNeed: (key) => tr("code.ci.editor.unknownNeed", { args: [key] }),
        duplicateInput: (name) =>
          tr("code.ci.editor.duplicateInput", { args: [name] }),
        inputOptions: () => tr("code.ci.editor.needsOption"),
        inputDefault: () => tr("code.ci.editor.defaultNotOption"),
      });
      if (saved) {
        const updated = await pipelineApi.updateCiPipeline({
          params: { projectId, pipelineSlug: saved.slug },
          body: definition,
        });
        setSaved(updated);
        // The new baseline. What was typed while it was saved stays.
        form.setInitialValues(values, { keepDirty: true });
      } else {
        focused.current = document.activeElement;
        setCreating(true);
        await pipelineApi.createCiPipeline({
          params: { projectId },
          body: { slug, ...definition },
        });
      }
      queryClient.invalidate(["ci-pipelines", projectId]);
      toast.success(
        tr(saved ? "code.ci.editor.updated" : "code.ci.editor.created", {
          args: [definition.name],
        }),
      );
      if (!saved) {
        guard.release();
        await router.push("projectSettingsPipelineEdit", {
          params: { projectSlug, pipelineSlug: slug },
        });
      }
    },
  });

  const guard = useUnsavedChangesGuard(() => form.hasUnsavedValues());

  // A refused save opens the item at fault, unless the one shown is at fault.
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  useEvents(
    {
      // Refused: the form is the reader's again.
      "form:submit:error": (event) => {
        if (event.id === form.id) setCreating(false);
      },
      "form:errors:changed": (event) => {
        if (event.id !== form.id) return;
        setErrors(event.errors);
        const nodes = Object.keys(event.errors).flatMap(
          (path) => ciEditorNodeOf(path) ?? [],
        );
        const first = nodes[0];
        if (!first) return;
        setSelected((current) =>
          nodes.some((it) => ciEditorNodeKey(it) === ciEditorNodeKey(current))
            ? current
            : first,
        );
        setItemOpen(true);
      },
    },
    [form],
  );

  const presetsQuery = useQuery(
    {
      key: ["ci-pipeline-presets", projectId],
      enabled: !saved,
      handler: () =>
        pipelineApi.listCiPipelinePresets({ params: { projectId } }),
      onError: () => {},
    },
    [projectId, saved],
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

  const machinesQuery = useQuery(
    {
      key: ["project-machines-ci-picker", projectId],
      enabled: project ? canInProject(project, "machine:read") : false,
      handler: () => machineApi.listMachines({ params: { projectId } }),
      onError: () => {},
    },
    [projectId],
  );

  const canRun = project ? canInProject(project, "ci:run") : false;
  const repoQuery = useQuery(
    {
      key: ["ci-settings-repo", projectId],
      enabled: Boolean(saved && canRun),
      handler: () => codeApi.getGitRepository({ params: { projectId } }),
      onError: () => {},
    },
    [projectId, saved, canRun],
  );
  const defaultBranch = repoQuery.data?.repository.defaultBranch ?? "main";

  const values = useFormValues(form) as CiPipelineForm;
  const { loading } = useFormState(form, ["loading"]);
  const unsaved = form.hasUnsavedValues();
  const jobs = values.jobs ?? [];
  // The query's cache outlives the page that creates the pipeline.
  const presets = saved ? [] : (presetsQuery.data?.presets ?? []);

  const open = (node: CiEditorNode) => {
    setSelected(node);
    setItemOpen(true);
  };

  /**
   * Puts other jobs, or other steps, in the pipeline, and shows one of them.
   */
  const rearrange = (next: CiJobForm[], node: CiEditorNode) => {
    form.input.jobs.set(next);
    form.clearErrors();
    setRevision((it) => it + 1);
    open(node);
  };

  const setSteps = (job: number, steps: CiJobForm["steps"], step: number) =>
    rearrange(
      jobs.map((it, index) => (index === job ? { ...it, steps } : it)),
      { kind: "step", job, step },
    );

  const applyPreset = async (preset: CiPipelinePreset) => {
    if (!(await guard.confirm())) return;
    const next = { ...preset, enabled: true };
    setSource(next);
    // Written here, not left to `initialValues`: the preset already applied
    // gives the same ones again, and the edits made since would stay.
    form.setInitialValues(toCiPipelineForm(next));
    form.clearErrors();
    setSelected({ kind: "step", job: 0, step: 0 });
    setRevision((it) => it + 1);
  };

  const pane = () => {
    const root = form.input.jobs;
    const onOutline = () => setItemOpen(false);
    const key = `${ciEditorNodeKey(selected)}:${revision}`;
    const job = selected.kind === "triggers" ? undefined : jobs[selected.job];
    if (selected.kind === "triggers" || !job) {
      return (
        <CiTriggersPane
          key={key}
          form={form}
          values={values}
          onOutline={onOutline}
        />
      );
    }
    const at = selected.job;
    if (selected.kind === "job") {
      return (
        <CiJobPane
          key={key}
          root={root}
          job={at}
          jobs={jobs}
          secretNames={(secretsQuery.data?.secrets ?? []).map((it) => it.name)}
          machines={(machinesQuery.data?.items ?? []).map((it) => it.slug)}
          onChange={(next) => root.set(next)}
          onOutline={onOutline}
          onMove={(to) =>
            rearrange(moved(jobs, at, to), { kind: "job", job: to })
          }
          onDuplicate={() =>
            rearrange(
              inserted(jobs, at + 1, {
                ...job,
                key: freeJobKey(jobs, job.key),
              }),
              { kind: "job", job: at + 1 },
            )
          }
          onDelete={() =>
            rearrange(removedJob(jobs, at), {
              kind: "job",
              job: Math.max(0, at - 1),
            })
          }
        />
      );
    }
    const step = selected.step;
    const value = job.steps[step];
    if (!value) return null;
    return (
      <CiStepPane
        key={key}
        root={root}
        job={at}
        step={step}
        value={value}
        count={job.steps.length}
        onOutline={onOutline}
        onMove={(to) => setSteps(at, moved(job.steps, step, to), to)}
        onDuplicate={() =>
          setSteps(at, inserted(job.steps, step + 1, value), step + 1)
        }
        onDelete={() =>
          setSteps(
            at,
            job.steps.filter((_, index) => index !== step),
            Math.max(0, step - 1),
          )
        }
      />
    );
  };

  return (
    <form
      {...form.props}
      className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6"
      data-testid="settings-pipeline-editor"
    >
      <fieldset disabled={creating} className="contents">
        <div className="bg-muted/40 flex shrink-0 flex-wrap items-center gap-2 border-b p-2">
          <Button
            size="icon"
            variant="minimal"
            aria-label={tr("code.ci.editor.back")}
            title={tr("code.ci.editor.back")}
            href={router.path("projectSettingsPipelines", {
              params: { projectSlug },
            })}
          >
            <ArrowLeft />
          </Button>
          <div className="min-w-0 flex-1 md:max-w-64">
            <Control
              input={form.input.name}
              label=""
              icon={null}
              placeholder={tr("code.ci.editor.name")}
              inputProps={{
                "aria-label": tr("code.ci.editor.name"),
                className: "font-medium",
              }}
            />
          </div>
          {saved ? (
            <span className="text-muted-foreground hidden font-mono text-xs md:inline">
              {saved.slug}
            </span>
          ) : (
            <div className="w-36">
              <Control
                input={form.input.slug}
                label=""
                icon={null}
                placeholder={tr("code.ci.editor.slug")}
                inputProps={{
                  "aria-label": tr("code.ci.editor.slug"),
                  className: "font-mono",
                }}
              />
            </div>
          )}
          <div className="flex items-center gap-2 md:ml-2">
            <Control
              input={form.input.enabled}
              switch
              disabled={creating}
              label=""
              inputProps={{
                "aria-label": tr("code.ci.pipeline.enabled"),
                title: tr("code.ci.pipeline.enabled"),
              }}
            />
            <span aria-hidden className="hidden text-sm md:inline">
              {tr("code.ci.pipeline.enabled")}
            </span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {unsaved && (
              <span
                role="status"
                className="text-warning-text flex items-center gap-1.5 text-xs"
              >
                <span className="bg-warning size-2 rounded-full" />
                <span className="max-md:sr-only">
                  {tr("code.ci.editor.unsaved")}
                </span>
              </span>
            )}
            {presets.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button type="button" variant="outlined">
                      <Sparkles />
                      {tr("code.ci.editor.presets")}
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  {presets.map((preset) => (
                    <DropdownMenuItem
                      key={preset.id}
                      title={preset.description}
                      onClick={() => void applyPreset(preset)}
                    >
                      {preset.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {saved && canRun && saved.enabled && saved.triggers.dispatch && (
              <Button
                type="button"
                variant="outlined"
                disabled={unsaved || loading}
                onClick={() => setRunning(true)}
              >
                <Play />
                {tr("code.ci.pipeline.run")}
              </Button>
            )}
            <Button
              type="submit"
              loading={loading}
              disabled={Boolean(saved) && !unsaved}
            >
              {saved ? tr("code.ci.editor.save") : tr("code.ci.editor.create")}
            </Button>
          </div>
        </div>

        {/* Inert too: the switches of a pane are no form controls. */}
        <div className="flex min-h-0 flex-1" inert={creating}>
          <CiPipelineOutline
            className={itemOpen ? "max-md:hidden" : undefined}
            values={values}
            errors={errors}
            selected={selected}
            onSelect={open}
            onAddStep={(job) => {
              const steps = jobs[job]!.steps;
              setSteps(job, [...steps, newStep()], steps.length);
            }}
            onAddJob={() =>
              rearrange([...jobs, newJob(jobs)], {
                kind: "job",
                job: jobs.length,
              })
            }
          />
          <div
            className={`flex min-w-0 flex-1 flex-col ${itemOpen ? "" : "max-md:hidden"}`}
          >
            {pane()}
          </div>
        </div>
      </fieldset>

      {running && saved && (
        <CiDispatchDialog
          key={repoQuery.data ? "ready" : "loading"}
          open
          onOpenChange={setRunning}
          projectId={projectId}
          defaultBranch={defaultBranch}
          pipeline={saved}
          onDispatched={(run) => {
            void router.push("projectSettingsPipelineRun", {
              params: { projectSlug, runId: run.id },
            });
          }}
        />
      )}
    </form>
  );
};
