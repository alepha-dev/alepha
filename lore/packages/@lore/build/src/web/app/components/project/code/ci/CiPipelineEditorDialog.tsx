import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Textarea,
  useToast,
} from "@alepha/ui";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";

import type { CiPipelineController } from "../../../../../../api/controllers/CiPipelineController.ts";
import type { CiPipelineJob } from "../../../../../../api/schemas/ciPipelineJobSchema.ts";
import type { CiPipeline } from "../../../../../../api/schemas/ciPipelineSchema.ts";
import type { CiPipelineTriggers } from "../../../../../../api/schemas/ciPipelineTriggersSchema.ts";

export interface CiPipelineEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  repoSlug: string;
  pipeline: CiPipeline | null;
  onSaved: () => void;
}

interface EditableStep {
  name: string;
  run: string;
  workingDirectory: string;
}

interface EditableJob {
  key: string;
  name: string;
  needs: string;
  cache: string;
  secrets: string;
  timeoutMinutes: string;
  services: string;
  steps: EditableStep[];
}

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function toEditableJobs(jobs: Record<string, CiPipelineJob>): EditableJob[] {
  return Object.entries(jobs).map(([key, job]) => ({
    key,
    name: job.name ?? "",
    needs: (job.needs ?? []).join(", "),
    cache: (job.cache ?? []).join(", "),
    secrets: (job.secrets ?? []).join(", "),
    timeoutMinutes:
      job.timeoutMinutes !== undefined ? String(job.timeoutMinutes) : "",
    services: Object.entries(job.services ?? {})
      .map(
        ([svcName, svc]) =>
          `${svcName}=${svc.image}:${(svc.ports ?? []).join("+")}`,
      )
      .join(", "),
    steps: job.steps.map((st) => ({
      name: st.name,
      run: st.run,
      workingDirectory: st.workingDirectory ?? "",
    })),
  }));
}

function fromEditableJobs(items: EditableJob[]): Record<string, CiPipelineJob> {
  const out: Record<string, CiPipelineJob> = {};
  for (const item of items) {
    const key = item.key.trim();
    if (!key) continue;
    const needs = splitCsv(item.needs);
    const cache = splitCsv(item.cache);
    const secrets = splitCsv(item.secrets);
    const parsedTimeout = item.timeoutMinutes.trim()
      ? Number(item.timeoutMinutes.trim())
      : undefined;
    const servicesEntries = splitCsv(item.services)
      .map(
        (entry): [string, { image: string; ports: number[] }] | undefined => {
          const eqIdx = entry.indexOf("=");
          const svcName =
            eqIdx > 0 ? entry.slice(0, eqIdx).trim() : `svc_${entry.length}`;
          const rest = eqIdx > 0 ? entry.slice(eqIdx + 1).trim() : entry;
          const lastColon = rest.lastIndexOf(":");
          if (lastColon <= 0) return undefined;
          const image = rest.slice(0, lastColon).trim();
          const ports = rest
            .slice(lastColon + 1)
            .split("+")
            .map((p) => Number(p.trim()))
            .filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535);
          if (!image || ports.length === 0) return undefined;
          return [svcName, { image, ports }];
        },
      )
      .filter((pair): pair is [string, { image: string; ports: number[] }] =>
        Boolean(pair),
      );
    const services =
      servicesEntries.length > 0
        ? Object.fromEntries(servicesEntries)
        : undefined;

    out[key] = {
      ...(item.name.trim() ? { name: item.name.trim() } : {}),
      ...(needs.length ? { needs } : {}),
      ...(cache.length ? { cache } : {}),
      ...(secrets.length ? { secrets } : {}),
      ...(parsedTimeout && Number.isInteger(parsedTimeout)
        ? { timeoutMinutes: parsedTimeout }
        : {}),
      ...(services ? { services } : {}),
      steps: item.steps.map((st) => ({
        name: st.name.trim() || "Step",
        run: st.run,
        ...(st.workingDirectory.trim()
          ? { workingDirectory: st.workingDirectory.trim() }
          : {}),
      })),
    };
  }
  return out;
}

/**
 * Create / edit dialog for a DB-defined Lore CI pipeline (`code_ci_pipelines`)
 * with starter preset picker, trigger rules, and DAG jobs/steps editor
 * (#E231, #Q5508).
 */
export const CiPipelineEditorDialog = (props: CiPipelineEditorDialogProps) => {
  const { tr } = useI18n();
  const toast = useToast();
  const pipelineApi = useClient<CiPipelineController>();
  const isEditing = Boolean(props.pipeline);

  const [slug, setSlug] = useState(props.pipeline?.slug ?? "verify");
  const [name, setName] = useState(props.pipeline?.name ?? "Verify");
  const [enabled, setEnabled] = useState(props.pipeline?.enabled ?? true);

  const [prEnabled, setPrEnabled] = useState(
    props.pipeline ? Boolean(props.pipeline.triggers.pull_request) : true,
  );
  const [prBranches, setPrBranches] = useState(
    props.pipeline
      ? (props.pipeline.triggers.pull_request?.branches ?? []).join(", ")
      : "main",
  );
  const [prPaths, setPrPaths] = useState(
    (props.pipeline?.triggers.pull_request?.paths ?? []).join(", "),
  );

  const [pushEnabled, setPushEnabled] = useState(
    Boolean(props.pipeline?.triggers.push),
  );
  const [pushBranches, setPushBranches] = useState(
    props.pipeline
      ? (props.pipeline.triggers.push?.branches ?? []).join(", ")
      : "main",
  );
  const [pushPaths, setPushPaths] = useState(
    (props.pipeline?.triggers.push?.paths ?? []).join(", "),
  );

  const [tagEnabled, setTagEnabled] = useState(
    Boolean(props.pipeline?.triggers.tag),
  );
  const [tagPatterns, setTagPatterns] = useState(
    props.pipeline
      ? (props.pipeline.triggers.tag?.tags ?? []).join(", ")
      : "v*",
  );

  const [dispatchEnabled, setDispatchEnabled] = useState(
    props.pipeline ? Boolean(props.pipeline.triggers.dispatch) : true,
  );

  const [jobs, setJobs] = useState<EditableJob[]>(() =>
    props.pipeline
      ? toEditableJobs(props.pipeline.jobs)
      : [
          {
            key: "verify",
            name: "Verify",
            needs: "",
            cache: "",
            secrets: "",
            timeoutMinutes: "",
            services: "",
            steps: [{ name: "Test", run: "yarn test", workingDirectory: "" }],
          },
        ],
  );

  const presetsQuery = useQuery(
    {
      key: ["ci-pipeline-presets", props.projectId, props.repoSlug],
      enabled: props.open && !isEditing,
      handler: () =>
        pipelineApi.listCiPipelinePresets({
          params: { projectId: props.projectId },
        }),
    },
    [props.open, isEditing, props.projectId, props.repoSlug],
  );

  const applyDefinition = (def: {
    slug: string;
    name: string;
    enabled?: boolean;
    triggers: CiPipelineTriggers;
    jobs: Record<string, CiPipelineJob>;
  }) => {
    setSlug(def.slug);
    setName(def.name);
    setEnabled(def.enabled ?? true);

    setPrEnabled(Boolean(def.triggers.pull_request));
    setPrBranches((def.triggers.pull_request?.branches ?? []).join(", "));
    setPrPaths((def.triggers.pull_request?.paths ?? []).join(", "));

    setPushEnabled(Boolean(def.triggers.push));
    setPushBranches((def.triggers.push?.branches ?? []).join(", "));
    setPushPaths((def.triggers.push?.paths ?? []).join(", "));

    setTagEnabled(Boolean(def.triggers.tag));
    setTagPatterns((def.triggers.tag?.tags ?? []).join(", "));

    setDispatchEnabled(Boolean(def.triggers.dispatch));
    setJobs(toEditableJobs(def.jobs));
  };

  const saveAction = useAction(
    {
      handler: async () => {
        const triggers: CiPipelineTriggers = {};
        if (prEnabled) {
          const branches = splitCsv(prBranches);
          const paths = splitCsv(prPaths);
          triggers.pull_request = {
            ...(branches.length ? { branches } : {}),
            ...(paths.length ? { paths } : {}),
          };
        }
        if (pushEnabled) {
          const branches = splitCsv(pushBranches);
          const paths = splitCsv(pushPaths);
          triggers.push = {
            ...(branches.length ? { branches } : {}),
            ...(paths.length ? { paths } : {}),
          };
        }
        if (tagEnabled) {
          const tags = splitCsv(tagPatterns);
          triggers.tag = tags.length ? { tags } : {};
        }
        if (dispatchEnabled) {
          triggers.dispatch = props.pipeline?.triggers.dispatch ?? {};
        }

        const builtJobs = fromEditableJobs(jobs);

        if (isEditing && props.pipeline) {
          await pipelineApi.updateCiPipeline({
            params: {
              projectId: props.projectId,
              slug: props.repoSlug,
              pipelineSlug: props.pipeline.slug,
            },
            body: {
              name: name.trim(),
              enabled,
              triggers,
              jobs: builtJobs,
            },
          });
          toast.success(tr("code.ci.editor.updated", { args: [name.trim()] }));
        } else {
          await pipelineApi.createCiPipeline({
            params: { projectId: props.projectId, slug: props.repoSlug },
            body: {
              slug: slug.trim(),
              name: name.trim(),
              enabled,
              triggers,
              jobs: builtJobs,
            },
          });
          toast.success(tr("code.ci.editor.created", { args: [name.trim()] }));
        }
        props.onOpenChange(false);
        props.onSaved();
      },
    },
    [
      isEditing,
      props.pipeline,
      props.projectId,
      props.repoSlug,
      slug,
      name,
      enabled,
      prEnabled,
      prBranches,
      prPaths,
      pushEnabled,
      pushBranches,
      pushPaths,
      tagEnabled,
      tagPatterns,
      dispatchEnabled,
      jobs,
    ],
  );

  const presets = presetsQuery.data?.presets ?? [];

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? tr("code.ci.editor.editTitle")
              : tr("code.ci.editor.createTitle")}
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-5 py-2">
          {!isEditing && presets.length > 0 && (
            <div className="flex flex-col gap-2">
              <span className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium uppercase">
                <Sparkles className="size-3.5" />
                {tr("code.ci.editor.presets")}
              </span>
              <div className="flex flex-wrap gap-2">
                {presets.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="sm"
                    variant="outlined"
                    onClick={() =>
                      applyDefinition({
                        slug: preset.slug,
                        name: preset.name,
                        enabled: true,
                        triggers: preset.triggers,
                        jobs: preset.jobs,
                      })
                    }
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{tr("code.ci.editor.name")}</span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Verify"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{tr("code.ci.editor.slug")}</span>
              <Input
                value={slug}
                disabled={isEditing}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="verify"
              />
            </label>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="size-4"
            />
            <span>{tr("code.ci.editor.enabled")}</span>
          </label>

          <div className="flex flex-col gap-3 rounded-md border p-3">
            <span className="text-sm font-medium">
              {tr("code.ci.editor.triggers")}
            </span>

            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={prEnabled}
                  onChange={(e) => setPrEnabled(e.target.checked)}
                />
                <span>{tr("code.ci.trigger.pullRequest")}</span>
              </label>
              {prEnabled && (
                <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-2">
                  <Input
                    value={prBranches}
                    onChange={(e) => setPrBranches(e.target.value)}
                    placeholder={tr("code.ci.editor.branchesPlaceholder")}
                  />
                  <Input
                    value={prPaths}
                    onChange={(e) => setPrPaths(e.target.value)}
                    placeholder={tr("code.ci.editor.pathsPlaceholder")}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={pushEnabled}
                  onChange={(e) => setPushEnabled(e.target.checked)}
                />
                <span>{tr("code.ci.trigger.push")}</span>
              </label>
              {pushEnabled && (
                <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-2">
                  <Input
                    value={pushBranches}
                    onChange={(e) => setPushBranches(e.target.value)}
                    placeholder={tr("code.ci.editor.branchesPlaceholder")}
                  />
                  <Input
                    value={pushPaths}
                    onChange={(e) => setPushPaths(e.target.value)}
                    placeholder={tr("code.ci.editor.pathsPlaceholder")}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={tagEnabled}
                  onChange={(e) => setTagEnabled(e.target.checked)}
                />
                <span>{tr("code.ci.trigger.tag")}</span>
              </label>
              {tagEnabled && (
                <div className="pl-6">
                  <Input
                    value={tagPatterns}
                    onChange={(e) => setTagPatterns(e.target.value)}
                    placeholder="v*"
                  />
                </div>
              )}
            </div>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={dispatchEnabled}
                onChange={(e) => setDispatchEnabled(e.target.checked)}
              />
              <span>{tr("code.ci.trigger.dispatch")}</span>
            </label>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">
                {tr("code.ci.editor.jobs")}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outlined"
                onClick={() =>
                  setJobs((prev) => [
                    ...prev,
                    {
                      key: `job_${prev.length + 1}`,
                      name: "",
                      needs: "",
                      cache: "",
                      secrets: "",
                      timeoutMinutes: "",
                      services: "",
                      steps: [{ name: "Run", run: "", workingDirectory: "" }],
                    },
                  ])
                }
              >
                <Plus className="mr-1 size-3.5" />
                {tr("code.ci.editor.addJob")}
              </Button>
            </div>

            {jobs.map((job, jobIndex) => (
              <div
                key={jobIndex}
                className="flex flex-col gap-3 rounded-md border p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="grid flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                    <Input
                      value={job.key}
                      onChange={(e) =>
                        setJobs((prev) =>
                          prev.map((j, idx) =>
                            idx === jobIndex
                              ? { ...j, key: e.target.value }
                              : j,
                          ),
                        )
                      }
                      placeholder={tr("code.ci.editor.jobKey")}
                    />
                    <Input
                      value={job.name}
                      onChange={(e) =>
                        setJobs((prev) =>
                          prev.map((j, idx) =>
                            idx === jobIndex
                              ? { ...j, name: e.target.value }
                              : j,
                          ),
                        )
                      }
                      placeholder={tr("code.ci.editor.jobName")}
                    />
                  </div>
                  {jobs.length > 1 && (
                    <Button
                      type="button"
                      size="icon"
                      variant="minimal"
                      onClick={() =>
                        setJobs((prev) =>
                          prev.filter((_, idx) => idx !== jobIndex),
                        )
                      }
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    value={job.needs}
                    onChange={(e) =>
                      setJobs((prev) =>
                        prev.map((j, idx) =>
                          idx === jobIndex
                            ? { ...j, needs: e.target.value }
                            : j,
                        ),
                      )
                    }
                    placeholder={tr("code.ci.editor.needsPlaceholder")}
                  />
                  <Input
                    value={job.cache}
                    onChange={(e) =>
                      setJobs((prev) =>
                        prev.map((j, idx) =>
                          idx === jobIndex
                            ? { ...j, cache: e.target.value }
                            : j,
                        ),
                      )
                    }
                    placeholder={tr("code.ci.editor.cachePlaceholder")}
                  />
                  <Input
                    value={job.secrets}
                    onChange={(e) =>
                      setJobs((prev) =>
                        prev.map((j, idx) =>
                          idx === jobIndex
                            ? { ...j, secrets: e.target.value }
                            : j,
                        ),
                      )
                    }
                    placeholder={tr("code.ci.editor.secretsPlaceholder")}
                  />
                  <Input
                    value={job.services}
                    onChange={(e) =>
                      setJobs((prev) =>
                        prev.map((j, idx) =>
                          idx === jobIndex
                            ? { ...j, services: e.target.value }
                            : j,
                        ),
                      )
                    }
                    placeholder={tr("code.ci.editor.servicesPlaceholder")}
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground text-xs font-medium uppercase">
                      {tr("code.ci.editor.steps")}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="minimal"
                      onClick={() =>
                        setJobs((prev) =>
                          prev.map((j, idx) =>
                            idx === jobIndex
                              ? {
                                  ...j,
                                  steps: [
                                    ...j.steps,
                                    { name: "", run: "", workingDirectory: "" },
                                  ],
                                }
                              : j,
                          ),
                        )
                      }
                    >
                      <Plus className="mr-1 size-3" />
                      {tr("code.ci.editor.addStep")}
                    </Button>
                  </div>

                  {job.steps.map((step, stepIndex) => (
                    <div
                      key={stepIndex}
                      className="bg-muted/30 flex flex-col gap-2 rounded border p-2"
                    >
                      <div className="flex items-center gap-2">
                        <Input
                          value={step.name}
                          onChange={(e) =>
                            setJobs((prev) =>
                              prev.map((j, idx) =>
                                idx === jobIndex
                                  ? {
                                      ...j,
                                      steps: j.steps.map((s, sIdx) =>
                                        sIdx === stepIndex
                                          ? { ...s, name: e.target.value }
                                          : s,
                                      ),
                                    }
                                  : j,
                              ),
                            )
                          }
                          placeholder={tr("code.ci.editor.stepName")}
                        />
                        <Input
                          value={step.workingDirectory}
                          onChange={(e) =>
                            setJobs((prev) =>
                              prev.map((j, idx) =>
                                idx === jobIndex
                                  ? {
                                      ...j,
                                      steps: j.steps.map((s, sIdx) =>
                                        sIdx === stepIndex
                                          ? {
                                              ...s,
                                              workingDirectory: e.target.value,
                                            }
                                          : s,
                                      ),
                                    }
                                  : j,
                              ),
                            )
                          }
                          placeholder={tr("code.ci.editor.stepCwd")}
                        />
                        {job.steps.length > 1 && (
                          <Button
                            type="button"
                            size="icon"
                            variant="minimal"
                            onClick={() =>
                              setJobs((prev) =>
                                prev.map((j, idx) =>
                                  idx === jobIndex
                                    ? {
                                        ...j,
                                        steps: j.steps.filter(
                                          (_, sIdx) => sIdx !== stepIndex,
                                        ),
                                      }
                                    : j,
                                ),
                              )
                            }
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        )}
                      </div>
                      <Textarea
                        rows={2}
                        className="font-mono text-xs"
                        value={step.run}
                        onChange={(e) =>
                          setJobs((prev) =>
                            prev.map((j, idx) =>
                              idx === jobIndex
                                ? {
                                    ...j,
                                    steps: j.steps.map((s, sIdx) =>
                                      sIdx === stepIndex
                                        ? { ...s, run: e.target.value }
                                        : s,
                                    ),
                                  }
                                : j,
                            ),
                          )
                        }
                        placeholder={tr("code.ci.editor.stepRun")}
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outlined"
            onClick={() => props.onOpenChange(false)}
          >
            {tr("common.cancel")}
          </Button>
          <Button
            type="button"
            loading={saveAction.loading}
            onClick={() => saveAction.run()}
          >
            {isEditing
              ? tr("code.ci.editor.save")
              : tr("code.ci.editor.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
