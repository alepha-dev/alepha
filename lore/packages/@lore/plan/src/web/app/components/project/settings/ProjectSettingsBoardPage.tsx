import { Button, Card, CardContent, Input, cn } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { settingsCardEdge } from "@alepha/ui/settings";
import {
  DndContext,
  useSortableItem,
  useSortableList,
} from "@alepha/ui/sortable";
import type { ProjectController } from "@lore/core/api";
import type { KanbanColumnSettings } from "@lore/core/schemas";
import {
  currentProjectAtom,
  setCurrentProject,
  type I18n,
} from "@lore/core/web";
import { z } from "alepha";
import { useAction, useAlepha, useClient, useStore } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { type KeyboardEvent, useId, useState } from "react";

import type { KanbanController } from "../../../../../api/controllers/KanbanController.ts";
import type { ColumnKind } from "../../kanban/KanbanColumn.tsx";
import { useKanbanColumnOps } from "../../kanban/useKanbanColumnOps.ts";

const MAX_COLUMNS = 5;

/**
 * The status picker's own one-field form.
 *
 * `z.text()` rather than the lifecycle enum, because the rows are handed to
 * the control as `items`: the four labels are localized, so an enum here
 * would restate the lifecycle without being the list that renders. Required, so
 * a column always maps onto a state.
 */
const columnStatusSchema = z.object({
  status: z.text(),
});

/**
 * Quests > Board: the kanban columns, their order, the lifecycle state each
 * one collapses to and its WIP limit.
 *
 * Split off the Work page (#Q2565), which had grown into the capability's
 * switches, the columns, the tag colours and the agent prompts
 * on one scroll. Always listed: the board is always on with Work.
 */
const ProjectSettingsBoardPage = () => {
  const { tr } = useI18n<I18n, "en">();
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
    <Card className={cn(settingsCardEdge, "py-4")}>
      <CardContent className="flex flex-col gap-3 px-4">
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">
            {tr("project.settings.kanban.columns.title")}
          </span>
          <span className="text-muted-foreground text-xs">
            {tr("project.settings.kanban.columns.description")}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <span id={hintId} className="sr-only">
            {tr("project.settings.kanban.columns.reorder.hint")}
          </span>
          <span aria-live="assertive" className="sr-only">
            {list.announcement}
          </span>
          <DndContext {...list.contextProps}>
            {list.order.map((col) => (
              <ColumnRow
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
    </Card>
  );
};

interface ColumnRowProps {
  name: string;
  disabled: boolean;
  /**
   * Held by the keyboard move.
   */
  picked: boolean;
  onReorderKey: (event: KeyboardEvent<HTMLElement>) => void;
  /**
   * The id of the hint that says how to move a column from the keyboard.
   */
  describedBy: string;
  /**
   * Which lifecycle state this column collapses to. The triple stays the
   * truth; a column only maps onto it (#1227).
   */
  status: Exclude<ColumnKind, "landing">;
  wipLimit?: number;
  onRename: (next: string) => void;
  onDelete: () => void;
  onSettings: (
    patch: Pick<KanbanColumnSettings, "status" | "wipLimit">,
  ) => void;
}

const ColumnRow = (props: ColumnRowProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [value, setValue] = useState(props.name);

  // `keepDirty: false` so the row follows the saved column: a refused or
  // rolled-back patch leaves `props.status` where it was, and the trigger
  // has to go back with it.
  const statusForm = useForm({
    schema: columnStatusSchema,
    initialValues: { status: props.status },
    keepDirty: false,
    handler: async () => {},
    onChange: (_key, next) =>
      props.onSettings({ status: next as ColumnRowProps["status"] }),
  });

  // The name is the identity the reorder endpoint speaks in, and it is
  // unique by construction — `addKanbanColumn` / `renameKanbanColumn`
  // refuse a duplicate.
  const item = useSortableItem(props.name, { disabled: props.disabled });
  const { isDragging, isOver } = item;

  return (
    <div
      // One element is both the thing that moves and the thing you drop
      // onto.
      ref={item.ref}
      data-testid="kanban-settings-column"
      data-column-name={props.name}
      style={{ ...item.style, opacity: isDragging ? 0.5 : undefined }}
      className={cn(
        "border-border bg-muted/30 flex items-center gap-2 rounded-md border px-2 py-1.5",
        (isOver || props.picked) && "border-primary",
      )}
    >
      {/*
        Only the grip is the activator: the row holds a text input, and
        making the whole row draggable would swallow every click into it.
        A real <button> rather than the bare icon, both because dnd-kit's
        activator ref wants an HTMLElement and because this is the control
        that reorders the board — it has to be reachable by keyboard.
      */}
      <button
        type="button"
        onPointerDown={item.onPointerDown}
        onKeyDown={props.disabled ? undefined : props.onReorderKey}
        aria-describedby={props.describedBy}
        aria-pressed={props.picked}
        aria-label={tr("project.settings.kanban.columns.reorder")}
        disabled={props.disabled}
        className={cn(
          "text-muted-foreground shrink-0 rounded-sm",
          "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none",
          props.disabled
            ? "cursor-not-allowed"
            : isDragging
              ? "cursor-grabbing"
              : "cursor-grab",
        )}
      >
        <GripVertical className="size-4" />
      </button>
      <Input
        value={value}
        disabled={props.disabled}
        onChange={(e) => setValue(e.currentTarget.value)}
        onBlur={() => {
          if (value !== props.name) props.onRename(value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.currentTarget as HTMLInputElement).blur();
          }
          if (e.key === "Escape") {
            setValue(props.name);
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
        placeholder={tr("project.settings.kanban.columns.placeholder")}
        className="h-8 flex-1 text-sm"
      />
      <Control
        input={statusForm.input.status}
        label=""
        disabled={props.disabled}
        inputProps={{
          "data-testid": "kanban-column-status",
          "aria-label": tr("project.settings.kanban.columns.status"),
        }}
        triggerClassName="h-8 text-xs"
        items={[
          {
            value: "draft",
            label: tr("project.settings.kanban.columns.status.draft"),
          },
          {
            value: "todo",
            label: tr("project.settings.kanban.columns.status.todo"),
          },
          {
            value: "in_progress",
            label: tr("project.settings.kanban.columns.status.inProgress"),
          },
          {
            value: "completed",
            label: tr("project.settings.kanban.columns.status.completed"),
          },
        ]}
      />
      <Input
        type="number"
        min={1}
        max={999}
        value={props.wipLimit ?? ""}
        disabled={props.disabled}
        data-testid="kanban-column-wip"
        aria-label={tr("project.settings.kanban.columns.wip")}
        placeholder={tr("project.settings.kanban.columns.wip.none")}
        className="h-8 w-20 text-xs"
        onChange={(e) => {
          const raw = Number(e.currentTarget.value);
          props.onSettings({
            wipLimit: Number.isFinite(raw) && raw > 0 ? raw : undefined,
          });
        }}
      />
      <Button
        variant="minimal"
        size="sm"
        disabled={props.disabled}
        onClick={props.onDelete}
        aria-label={tr("project.settings.kanban.columns.delete")}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
};

export default ProjectSettingsBoardPage;
