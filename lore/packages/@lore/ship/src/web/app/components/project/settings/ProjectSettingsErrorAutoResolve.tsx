import { Button, CardContent } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsSection } from "@alepha/ui/settings";
import type { ProjectController } from "@lore/core/api";
import { currentProjectAtom, setCurrentProject, useRank } from "@lore/core/web";
import { z } from "alepha";
import { useAlepha, useClient, useStore } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

/**
 * Plan > Errors: quiet hours after a linked fix quest goes live before Lore
 * auto-resolves the error (#Q5388). Empty uses the 24-hour default; `0`
 * disables auto-resolve.
 */
const ProjectSettingsErrorAutoResolve = () => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const { can } = useRank();
  const projectApi = useClient<ProjectController>();
  const [project] = useStore(currentProjectAtom);
  const editable = can("project:update");

  const form = useForm({
    schema: z.object({
      errorAutoResolveHours: z.integer().min(0).max(720).optional(),
    }),
    initialValues: {
      errorAutoResolveHours: project?.errorAutoResolveHours,
    },
    handler: async ({ errorAutoResolveHours }) => {
      if (!project) return;
      const updated = await projectApi.updateProjectById({
        params: { id: project.id },
        body: { errorAutoResolveHours: errorAutoResolveHours ?? null },
      });
      setCurrentProject(alepha, updated);
    },
  });
  const { loading } = useFormState(form, ["loading"]);

  if (!project) return null;

  return (
    <SettingsSection>
      <CardContent className="px-4 py-3">
        <form
          {...form.props}
          className="flex flex-col gap-3 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6"
        >
          <Control
            input={form.input.errorAutoResolveHours}
            label={tr("errors.autoResolve.title")}
            description={tr("errors.autoResolve.description")}
            placeholder="24"
            disabled={!editable}
          />
          <div className="flex justify-start sm:justify-end">
            <Button
              type="submit"
              variant="outlined"
              loading={loading}
              disabled={!editable}
            >
              {tr("errors.autoResolve.save")}
            </Button>
          </div>
        </form>
      </CardContent>
    </SettingsSection>
  );
};

export default ProjectSettingsErrorAutoResolve;
