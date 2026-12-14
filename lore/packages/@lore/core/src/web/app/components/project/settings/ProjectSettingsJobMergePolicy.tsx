import { Button } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow } from "@alepha/ui/settings";
import { z } from "alepha";
import {
  useAction,
  useAlepha,
  useClient,
  useQuery,
  useStore,
} from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { HostJobController } from "../../../../../api/controllers/HostJobController.ts";
import type { ProjectController } from "../../../../../api/controllers/ProjectController.ts";
import {
  JOB_MERGE_POLICIES,
  JOB_MERGE_POLICY_DEFAULT,
  type JobMergePolicy,
} from "../../../../../api/schemas/jobMergePolicy.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { setCurrentProject } from "../../../services/currentProjectWrite.ts";
import type { I18n } from "../../../services/I18n.ts";
import { canInProject } from "../../../services/projectRank.ts";

/**
 * Settings > General > GitHub: how an agent job's pull request lands
 * (#Q4690). No job merges (#Q5102): Lore lands the ready ones, and the
 * policy says what it does once one is green: merge it through its App (the
 * default), turn on GitHub's auto-merge, or nothing, leaving it for review.
 * A one-field form whose change is the write; the default is stored as no
 * value. The row's description is the chosen policy's.
 *
 * Land now (#Q5101, #Q5103) lands the ready job pull requests without the
 * five-minute wait; disabled with its reason while a batch lands, and
 * absent under review.
 */
const ProjectSettingsJobMergePolicy = () => {
  const { tr } = useI18n<I18n, "en">();
  const alepha = useAlepha();
  const projectApi = useClient<ProjectController>();
  const [project] = useStore(currentProjectAtom);
  const policy = project?.jobMergePolicy ?? JOB_MERGE_POLICY_DEFAULT;
  const canEdit = canInProject(project, "project:update");

  const save = useAction<[next: JobMergePolicy], void>(
    {
      handler: async (_context, next) => {
        if (!project) return;
        const updated = await projectApi.updateProjectById({
          params: { id: project.id },
          body: {
            jobMergePolicy: next === JOB_MERGE_POLICY_DEFAULT ? null : next,
          },
        });
        setCurrentProject(alepha, updated);
      },
    },
    [projectApi, project?.id],
  );
  const jobApi = useClient<HostJobController>();
  const landing = useQuery(
    {
      key: ["project-landing", project?.id],
      handler: async () =>
        project
          ? await jobApi.getLanding({ params: { projectId: project.id } })
          : { open: false },
      enabled: !!project && jobApi.getLanding.can(),
      onError: () => {},
    },
    [jobApi, project?.id],
  );
  const landNow = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        await jobApi.landNow({ params: { projectId: project.id } });
        await landing.refetch();
      },
    },
    [jobApi, project?.id],
  );
  // A batch held on the base's red lets Land now merge beside it (#Q5118).
  const busy = landing.data?.open === true && !landing.data.held;
  const busyReason = landing.data?.landingPullRequest
    ? tr("project.github.landNow.busyPr", {
        args: [String(landing.data.landingPullRequest.number)],
      })
    : tr("project.github.landNow.busy");

  const form = useForm(
    {
      schema: z.object({ policy: z.enum(JOB_MERGE_POLICIES) }),
      initialValues: { policy },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, next) => {
        if (next !== policy) void save.run(next as JobMergePolicy);
      },
    },
    [project?.id, policy],
  );

  if (!project) return null;

  return (
    <SettingsRow
      label={tr("project.github.mergePolicy")}
      description={
        {
          lore: tr("project.github.mergePolicy.lore.description"),
          github: tr("project.github.mergePolicy.github.description"),
          review: tr("project.github.mergePolicy.review.description"),
        }[policy]
      }
    >
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center">
        <Control
          select
          input={form.input.policy}
          label=""
          disabled={save.loading || !canEdit}
          triggerClassName="w-full sm:w-64"
          inputProps={{
            "aria-label": tr("project.github.mergePolicy"),
            "data-testid": "project-settings-job-merge-policy",
          }}
          items={[
            { value: "lore", label: tr("project.github.mergePolicy.lore") },
            { value: "github", label: tr("project.github.mergePolicy.github") },
            { value: "review", label: tr("project.github.mergePolicy.review") },
          ]}
        />
        {policy !== "review" && jobApi.landNow.can() && (
          <Button
            type="button"
            variant="outlined"
            data-testid="project-settings-land-now"
            disabled={busy}
            title={busy ? busyReason : undefined}
            loading={landNow.loading}
            onClick={() => void landNow.run()}
          >
            {tr("project.github.landNow")}
          </Button>
        )}
      </div>
    </SettingsRow>
  );
};

export default ProjectSettingsJobMergePolicy;
