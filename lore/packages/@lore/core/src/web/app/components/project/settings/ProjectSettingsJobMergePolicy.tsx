import { Button } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow } from "@alepha/ui/settings";
import { z } from "alepha";
import { useAction, useAlepha, useClient, useStore } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { HostJobController } from "../../../../../api/controllers/HostJobController.ts";
import type { ProjectController } from "../../../../../api/controllers/ProjectController.ts";
import {
  JOB_MERGE_POLICIES,
  JOB_MERGE_POLICY_DEFAULT,
  type JobMergePolicy,
} from "../../../../../api/schemas/jobMergePolicy.ts";
import {
  REVIEW_POLICIES,
  REVIEW_POLICY_DEFAULT,
  type ReviewPolicy,
} from "../../../../../api/schemas/reviewPolicy.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { setCurrentProject } from "../../../helpers/currentProjectWrite.ts";
import { canInProject } from "../../../helpers/projectRank.ts";

/**
 * Settings > General: whether Lore lands the landing branches on its own
 * (#Q4690, narrowed by #Q5781): `lore` once the wait runs out (the default,
 * stored as no value), `review` only on Land now. A one-field form whose
 * change is the write. The row's description is the chosen policy's.
 *
 * Land now (#Q5101, #Q5103) lands the landing branches without the
 * five-minute wait.
 */
const ProjectSettingsJobMergePolicy = () => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const projectApi = useClient<ProjectController>();
  const [project] = useStore(currentProjectAtom);
  const policy: JobMergePolicy =
    project?.jobMergePolicy ?? JOB_MERGE_POLICY_DEFAULT;
  const reviewPolicy: ReviewPolicy =
    project?.reviewPolicy ?? REVIEW_POLICY_DEFAULT;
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
  const saveReview = useAction<[next: ReviewPolicy], void>(
    {
      handler: async (_context, next) => {
        if (!project) return;
        const updated = await projectApi.updateProjectById({
          params: { id: project.id },
          body: {
            reviewPolicy: next === REVIEW_POLICY_DEFAULT ? null : next,
          },
        });
        setCurrentProject(alepha, updated);
      },
    },
    [projectApi, project?.id],
  );
  const jobApi = useClient<HostJobController>();
  const landNow = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        await jobApi.landNow({ params: { projectId: project.id } });
      },
    },
    [jobApi, project?.id],
  );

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
  const reviewForm = useForm(
    {
      schema: z.object({ reviewPolicy: z.enum(REVIEW_POLICIES) }),
      initialValues: { reviewPolicy },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, next) => {
        if (next !== reviewPolicy) void saveReview.run(next as ReviewPolicy);
      },
    },
    [project?.id, reviewPolicy],
  );
  if (!project) return null;

  return (
    <>
      <SettingsRow
        label={tr("project.landing")}
        description={
          {
            lore: tr("project.landing.lore.description"),
            review: tr("project.landing.review.description"),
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
              "aria-label": tr("project.landing"),
              "data-testid": "project-settings-job-merge-policy",
            }}
            items={[
              { value: "lore", label: tr("project.landing.lore") },
              { value: "review", label: tr("project.landing.review") },
            ]}
          />
          {jobApi.landNow.can() && (
            <Button
              type="button"
              variant="outlined"
              data-testid="project-settings-land-now"
              loading={landNow.loading}
              onClick={() => void landNow.run()}
            >
              {tr("project.github.landNow")}
            </Button>
          )}
        </div>
      </SettingsRow>
      <SettingsRow
        label={tr("project.reviewPolicy")}
        description={
          {
            none: tr("project.reviewPolicy.none.description"),
            always: tr("project.reviewPolicy.always.description"),
            risk: tr("project.reviewPolicy.risk.description"),
          }[reviewPolicy]
        }
      >
        <Control
          select
          input={reviewForm.input.reviewPolicy}
          label=""
          disabled={saveReview.loading || !canEdit}
          triggerClassName="w-full sm:w-64"
          inputProps={{
            "aria-label": tr("project.reviewPolicy"),
            "data-testid": "project-settings-review-policy",
          }}
          items={[
            { value: "none", label: tr("project.reviewPolicy.none") },
            { value: "always", label: tr("project.reviewPolicy.always") },
            { value: "risk", label: tr("project.reviewPolicy.risk") },
          ]}
        />
      </SettingsRow>
    </>
  );
};

export default ProjectSettingsJobMergePolicy;
