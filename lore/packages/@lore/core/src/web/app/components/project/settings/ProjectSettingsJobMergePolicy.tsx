import { Control } from "@alepha/ui/form";
import { SettingsRow } from "@alepha/ui/settings";
import { z } from "alepha";
import { useAction, useAlepha, useClient, useStore } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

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
 * (#Q4690). Lore merges it once green (the default), GitHub's auto-merge
 * does, or nobody does and it waits for review. A one-field form whose
 * change is the write; the default is stored as no value.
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
      description={tr("project.github.mergePolicy.description")}
    >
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
    </SettingsRow>
  );
};

export default ProjectSettingsJobMergePolicy;
