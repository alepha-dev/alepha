import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import type { ProjectController } from "@lore/core/api";
import {
  KANBAN_CARD_STYLE_DEFAULT,
  KANBAN_CARD_STYLES,
  type KanbanCardStyle,
} from "@lore/core/schemas";
import { currentProjectAtom, setCurrentProject } from "@lore/core/web";
import { z } from "alepha";
import { useAction, useAlepha, useClient, useStore } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

/**
 * How the project's board draws its cards, for every member (#Q6608): a
 * one-field form whose change is the write. Compact is stored as no value.
 */
const ProjectSettingsBoardCardStyle = () => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const projectApi = useClient<ProjectController>();
  const [project] = useStore(currentProjectAtom);
  const style: KanbanCardStyle =
    project?.kanbanCardStyle ?? KANBAN_CARD_STYLE_DEFAULT;

  const save = useAction<[next: KanbanCardStyle], void>(
    {
      handler: async (_context, next) => {
        if (!project) return;
        const updated = await projectApi.updateProjectById({
          params: { id: project.id },
          body: {
            kanbanCardStyle: next === KANBAN_CARD_STYLE_DEFAULT ? null : next,
          },
        });
        setCurrentProject(alepha, updated);
      },
    },
    [projectApi, alepha, project?.id],
  );

  const form = useForm(
    {
      schema: z.object({ style: z.enum(KANBAN_CARD_STYLES) }),
      initialValues: { style },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, next) => {
        if (next !== style) void save.run(next as KanbanCardStyle);
      },
    },
    [project?.id, style],
  );

  if (!project) return null;

  return (
    <SettingsSection
      id="cards"
      title={tr("project.settings.kanban.cards.title")}
    >
      <SettingsRow
        label={tr("kanban.cards.style")}
        description={tr("project.settings.kanban.cards.description")}
      >
        <Control
          select
          input={form.input.style}
          label=""
          disabled={save.loading || !projectApi.updateProjectById.can()}
          triggerClassName="w-full sm:w-48"
          inputProps={{
            "aria-label": tr("kanban.cards.style"),
            "data-testid": "project-settings-card-style",
          }}
          items={[
            { value: "compact", label: tr("kanban.cards.compact") },
            { value: "clean", label: tr("kanban.cards.clean") },
          ]}
        />
      </SettingsRow>
    </SettingsSection>
  );
};

export default ProjectSettingsBoardCardStyle;
