import { Button, CardContent } from "@alepha/ui";
import { SettingsSection } from "@alepha/ui/settings";
import { DndContext, useSortableList } from "@alepha/ui/sortable";
import type { ProjectController } from "@lore/core/api";
import type { KanbanColumnSettings } from "@lore/core/schemas";
import { currentProjectAtom, setCurrentProject } from "@lore/core/web";
import { useAction, useAlepha, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Plus } from "lucide-react";
import { useId, useState } from "react";

import type { KanbanController } from "../../../../../api/controllers/KanbanController.ts";
import { useKanbanColumnOps } from "../../kanban/useKanbanColumnOps.ts";
import ProjectSettingsBoardCardStyle from "./ProjectSettingsBoardCardStyle.tsx";
import ProjectSettingsBoardColumnRow from "./ProjectSettingsBoardColumnRow.tsx";

const MAX_COLUMNS = 5;

/**
 * Quests > Kanban: the kanban columns, their order, the lifecycle state each
 * one collapses to and its WIP limit, then how its cards are drawn.
 *
 * Split off the Work page (#Q2565), which had grown into the capability's
 * switches, the columns, the tag colours and the agent prompts
 * on one scroll. Always listed: the board is always on with Work.
 */
const ProjectSettingsBoardPage = () => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const projectApi = useClient<ProjectController>();
  const kanbanApi = useClient<KanbanController>();
  const [project] = useStore(currentProjectAtom);

  const persisted = project?.kanbanColumns ?? ["In Progress"];
  // Seeded once, on mount. There is deliberately no "the project changed
  // underneath us" reset: every project switch goes through
  // `router.path("project", …)` — the project root — so this page unmounts
  // and remounts rather than being handed another project's columns.
  const [columns, setColumns] = useState<string[]>(persisted);
  const hintId = useId();

  /**
   * Add, rename and delete go through the board's own hook, so Settings and
   * the board ask the server the same question and keep the same two atoms
   * true (#Q2324). The list here is re-read from `currentProjectAtom` after
   * each of them, which is what the hook has just written.
   */
  const columnOps = useKanbanColumnOps(project?.id ?? 0, () =>
    setColumns(
      alepha.store.get(currentProjectAtom)?.kanbanColumns ?? ["In Progress"],
    ),
  );

  /**
   * Per-column settings: which lifecycle state the column collapses to
   * (#1227) and its WIP limit (#1228).
   *
   * The whole map goes over the wire, because removing a key is how a
   * setting is cleared and a server-side merge has no way to say that.
   */
  const settingsAction = useAction<
    [name: string, patch: Pick<KanbanColumnSettings, "status" | "wipLimit">],
    void
  >(
    {
      handler: async (_ctx, name, patch) => {
        if (!project) return;
        const current = project.kanbanColumnConfig ?? {};
        const merged = { ...current[name], ...patch };
        // Strip keys back to absent rather than storing a default:
        // "in_progress" and "no limit" are what a column means with no entry
        // at all, so writing them would leave two encodings of one state.
        const settings: Record<string, unknown> = {};
        if (merged.status && merged.status !== "in_progress") {
          settings.status = merged.status;
        }
        if (merged.wipLimit) settings.wipLimit = merged.wipLimit;

        const next = { ...current };
        if (Object.keys(settings).length) {
          next[name] = settings as (typeof current)[string];
        } else {
          delete next[name];
        }

        const updated = await projectApi.updateProjectById({
          params: { id: project.id },
          body: { kanbanColumnConfig: next },
        });
        setCurrentProject(alepha, updated);
      },
    },
    [projectApi, alepha, project],
  );

  const reorderAction = useAction<[next: string[], previous: string[]], void>(
    {
      handler: async (_ctx, next, previous) => {
        if (!project) return;
        // Optimistic: the row has to follow the cursor's release immediately,
        // so the new order is painted first, and a refusal puts the persisted
        // one back and rethrows, which is what reports it.
        setColumns(next);
        try {
          await kanbanApi.reorderKanbanColumns({
            params: { id: project.id },
            body: { columns: next },
          });
        } catch (error) {
          setColumns(previous);
          throw error;
        }
        setCurrentProject(alepha, { ...project, kanbanColumns: next });
      },
    },
    [kanbanApi, alepha, project],
  );

  // The shared sortable list (#Q4128): dragged by the grip, or moved from
  // the keyboard on it. The grip sits beside a text input; without a
  // distance threshold a click that grazes it starts a drag instead of
  // focusing the field.
  const list = useSortableList<string>({
    ids: columns,
    labelOf: (name) => name,
    activationDistance: 8,
    onReorder: (next, previous) => void reorderAction.run(next, previous),
    announcements: {
      picked: (name) => tr("dock.reorder.picked", { args: [name] }),
      moved: (name, at, total) =>
        tr("dock.reorder.moved", { args: [name, String(at), String(total)] }),
      dropped: (name) => tr("dock.reorder.dropped", { args: [name] }),
      cancelled: (name) => tr("dock.reorder.cancelled", { args: [name] }),
    },
  });

  /**
   * Every column control waits while any of these runs (#E59 rule 10): the
   * rows used to be held by a key naming the operation in flight, and over
   * `useAction` a second row's control would take a click and drop it.
   */
  const busy =
    columnOps.loading || settingsAction.loading || reorderAction.loading;

  if (!project) return null;

  const handleAdd = () => void columnOps.add(`Column ${columns.length + 1}`);

  const handleRename = (oldName: string, newName: string) =>
    void columnOps.rename(oldName, newName);

  const handleDelete = (name: string) => void columnOps.remove(name);

  return (
    <>
      <SettingsSection
        id="board"
        title={tr("project.settings.kanban.columns.title")}
        description={tr("project.settings.kanban.columns.description")}
      >
        <CardContent className="flex flex-col gap-3 px-4 py-4">
          <div className="flex flex-col gap-2">
            <span id={hintId} className="sr-only">
              {tr("project.settings.kanban.columns.reorder.hint")}
            </span>
            <span aria-live="assertive" className="sr-only">
              {list.announcement}
            </span>
            <DndContext {...list.contextProps}>
              {list.order.map((col) => (
                <ProjectSettingsBoardColumnRow
                  key={col}
                  name={col}
                  picked={list.picked === col}
                  onReorderKey={list.onKeyDown(col)}
                  describedBy={hintId}
                  disabled={busy || !projectApi.updateProjectById.can()}
                  status={
                    project.kanbanColumnConfig?.[col]?.status ?? "in_progress"
                  }
                  wipLimit={project.kanbanColumnConfig?.[col]?.wipLimit}
                  onRename={(newName) => handleRename(col, newName)}
                  onDelete={() => handleDelete(col)}
                  onSettings={(patch) => void settingsAction.run(col, patch)}
                />
              ))}
            </DndContext>
          </div>

          <div>
            <Button
              variant="outlined"
              size="sm"
              loading={columnOps.adding}
              disabled={
                columns.length >= MAX_COLUMNS ||
                busy ||
                !kanbanApi.addKanbanColumn.can()
              }
              onClick={handleAdd}
            >
              <Plus className="size-3.5" />
              {tr("project.settings.kanban.columns.add")}
            </Button>
          </div>
        </CardContent>
      </SettingsSection>
      <ProjectSettingsBoardCardStyle />
    </>
  );
};

export default ProjectSettingsBoardPage;
