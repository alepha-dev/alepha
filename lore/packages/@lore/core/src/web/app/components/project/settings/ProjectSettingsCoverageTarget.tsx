import { Button, CardContent } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsSection } from "@alepha/ui/settings";
import { z } from "alepha";
import { useAlepha, useClient, useStore } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { ProjectController } from "../../../../../api/controllers/ProjectController.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { setCurrentProject } from "../../../helpers/currentProjectWrite.ts";

export interface ProjectSettingsCoverageTargetProps {
  /**
   * Render only the inner row without wrapping in a standalone
   * `SettingsSection`, for embedding inside a grouped section card (#Q5613).
   */
  bare?: boolean;
}

/**
 * The coverage target the Delivery tab draws as a line (#Q3010). Empty means
 * no target, and no line.
 */
const ProjectSettingsCoverageTarget = (
  props: ProjectSettingsCoverageTargetProps,
) => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const projectApi = useClient<ProjectController>();
  const [project] = useStore(currentProjectAtom);

  const form = useForm({
    schema: z.object({
      coverageTarget: z.integer().min(0).max(100).optional(),
    }),
    initialValues: { coverageTarget: project?.coverageTarget },
    handler: async ({ coverageTarget }) => {
      if (!project) {
        return;
      }
      const updated = await projectApi.updateProjectById({
        params: { id: project.id },
        body: { coverageTarget: coverageTarget ?? null },
      });
      setCurrentProject(alepha, updated);
    },
  });
  const { loading } = useFormState(form, ["loading"]);

  // The card edge of `SettingsSection` and the grid of `SettingsRow`, so it
  // matches the other cards of the page and its Save sits on the right,
  // vertically centred, like the ignore rules' Manage button (#Q3373).
  const content = (
    <CardContent className="px-4 py-3">
      <form
        {...form.props}
        className="flex flex-col gap-3 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6"
      >
        <Control
          input={form.input.coverageTarget}
          label={tr("project.settings.coverageTarget")}
          description={tr("project.settings.coverageTarget.hint")}
        />
        <div className="flex justify-start sm:justify-end">
          <Button type="submit" variant="outlined" loading={loading}>
            {tr("project.settings.coverageTarget.save")}
          </Button>
        </div>
      </form>
    </CardContent>
  );

  if (props.bare) return content;

  return <SettingsSection>{content}</SettingsSection>;
};

export default ProjectSettingsCoverageTarget;
