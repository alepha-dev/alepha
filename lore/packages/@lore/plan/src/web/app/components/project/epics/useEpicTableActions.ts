import { useDialog, useOptimisticWrite } from "@alepha/ui";
import type {
  BulkAction,
  BulkActionContext,
  BulkMenuAction,
  RowActionContext,
} from "@alepha/ui/table";
import type { ProjectResource } from "@lore/core/schemas";
import { settleBulk, useBulkReport } from "@lore/core/web";
import { useAction, useClient, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Archive, ArchiveRestore, Flag, Play, Trash2 } from "lucide-react";

import type { EpicController } from "../../../../../api/controllers/EpicController.ts";
import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { useQuestMutations } from "../../shared/useQuestMutations.ts";
import { useReleaseCascadeToast } from "../releases/useReleaseCascadeToast.ts";
import { useReleaseLabel } from "../releases/useReleaseLabel.ts";
import { isDeletable, openQuestsOf } from "./epicStatus.ts";
import { isShelvable } from "./projectEpicsModel.ts";
import { useConfirmEpicDelete } from "./useConfirmEpicDelete.ts";

export interface UseEpicTableActionsInput {
  project?: ProjectResource;
  releases?: ReleaseResource[];
  hidesShelved: () => boolean;
}

/**
 * Owns row and bulk mutations for `ProjectEpics` (#Q5479): release assignment
 * with cascade reporting, optimistic status/shelve/unshelve/delete, bulk
 * ready/shelve/unshelve/delete, and the shared `busy` flag.
 */
export const useEpicTableActions = (input: UseEpicTableActionsInput) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const optimistic = useOptimisticWrite();
  const confirmDelete = useConfirmEpicDelete();
  const queries = useQueryClient();
  const questMutations = useQuestMutations();
  const epicApi = useClient<EpicController>();
  const reportBulk = useBulkReport();
  const reportCascade = useReleaseCascadeToast();

  const { project, releases, hidesShelved } = input;
  const releaseLabel = useReleaseLabel();

  const setReleaseAction = useAction<
    [epic: EpicResource, releaseId: number | null, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, epic, releaseId, refresh) => {
        const updated = await epicApi.updateEpic({
          params: { id: epic.id },
          body: { releaseId },
        });
        refresh();
        reportCascade(updated.releaseCascade);
      },
    },
    [epicApi, reportCascade],
  );

  const ref = (epic: EpicResource) => `#E${epic.number}`;

  const refreshQuests = () => {
    queries.invalidate(["quests", project?.id]);
    queries.invalidate(["quest", project?.id]);
    queries.invalidate(["quest-line"]);
    void questMutations.refreshCount();
  };

  const invalidateWork = () => {
    queries.invalidate(["quests", project?.id]);
    queries.invalidate(["quest", project?.id]);
    queries.invalidate(["quest-line"]);
    queries.invalidate(["epics", project?.id]);
  };

  const setStatus = (
    epic: EpicResource,
    status: "draft" | "ready",
    ctx: RowActionContext<EpicResource>,
  ) =>
    void optimistic.run({
      message: tr(status === "ready" ? "epic.done.ready" : "epic.done.draft", {
        args: [ref(epic)],
      }),
      apply: () => ctx.optimistic.patch(epic, { ...epic, status }),
      commit: () =>
        epicApi.setEpicStatus({ params: { id: epic.id }, body: { status } }),
      onCommitted: refreshQuests,
    });

  const shelve = (epic: EpicResource, ctx: RowActionContext<EpicResource>) => {
    const open = openQuestsOf(epic);
    void optimistic.run({
      message: tr("epic.done.shelved", { args: [ref(epic)] }),
      description:
        open > 0
          ? tr("epic.done.shelvedQuests", { args: [String(open)] })
          : undefined,
      apply: () =>
        hidesShelved()
          ? ctx.optimistic.remove(epic)
          : ctx.optimistic.patch(epic, { ...epic, status: "shelved" }),
      commit: () => epicApi.shelveEpic({ params: { id: epic.id } }),
      onCommitted: invalidateWork,
    });
  };

  const unshelve = (epic: EpicResource, ctx: RowActionContext<EpicResource>) =>
    void optimistic.run({
      message: tr("epic.done.unshelved", { args: [ref(epic)] }),
      apply: () =>
        ctx.optimistic.patch(epic, {
          ...epic,
          status: epic.startedAt ? "in_progress" : "draft",
        }),
      commit: () => epicApi.unshelveEpic({ params: { id: epic.id } }),
      onCommitted: invalidateWork,
    });

  const remove = async (
    epic: EpicResource,
    ctx: RowActionContext<EpicResource>,
  ) => {
    if (!(await confirmDelete(epic))) return;
    void optimistic.run({
      message: tr("epic.done.deleted", { args: [ref(epic)] }),
      intent: "primary",
      apply: () => ctx.optimistic.remove(epic),
      commit: () => epicApi.deleteEpic({ params: { id: epic.id } }),
      onCommitted: invalidateWork,
    });
  };

  const bulkReleaseAction = useAction<
    [
      release: ReleaseResource,
      selected: EpicResource[],
      ctx: BulkActionContext,
    ],
    void
  >(
    {
      handler: async (_ctx, release, selected, ctx) => {
        const outcome = await settleBulk(
          selected.map((epic) => epic.id),
          (id, options) =>
            epicApi.updateEpic(
              { params: { id }, body: { releaseId: release.id } },
              options,
            ),
        );
        reportBulk(
          outcome,
          tr("board.bulk.released", {
            args: [String(outcome.done.length), release.tag ?? release.title],
          }),
        );
        ctx.refresh();
        ctx.clearSelection();
      },
    },
    [epicApi, reportBulk, tr],
  );

  const bulkReady = (
    selected: EpicResource[],
    ctx: BulkActionContext<EpicResource>,
  ) => {
    const ids = selected.map((epic) => epic.id);
    ctx.clearSelection();
    const handles = selected.map((epic) =>
      ctx.optimistic.patch(epic, { ...epic, status: "ready" }),
    );
    void optimistic.run({
      message: tr("epic.done.bulkReady", { args: [String(ids.length)] }),
      apply: () => ({
        rollback: () => handles.forEach((h) => h.rollback()),
        settle: () => handles.forEach((h) => h.settle()),
      }),
      commit: async () => {
        const outcome = await settleBulk(ids, (id, options) =>
          epicApi.setEpicStatus(
            { params: { id }, body: { status: "ready" } },
            options,
          ),
        );
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
      onCommitted: refreshQuests,
    });
  };

  const bulkDelete = async (
    selected: EpicResource[],
    ctx: BulkActionContext<EpicResource>,
  ) => {
    const deletable = selected.filter(isDeletable);
    const skipped = selected.filter((epic) => !isDeletable(epic));
    const n = String(deletable.length);
    const quests = deletable.reduce(
      (sum, epic) => sum + epic.progress.total,
      0,
    );
    const description = [
      tr("epic.bulk.delete.description", { args: [String(quests)] }),
      ...(skipped.length > 0
        ? [
            tr("epic.bulk.delete.skipped", {
              args: [
                skipped
                  .map((epic) => `#E${epic.number} ${epic.title}`)
                  .join(", "),
              ],
            }),
          ]
        : []),
    ].join(" ");
    const confirmed = await dialog.confirm({
      title: tr("epic.bulk.delete.title", { args: [n] }),
      description,
      confirmLabel: tr("epic.bulk.delete.confirm", { args: [n] }),
      cancelLabel: tr("common.cancel"),
      destructive: true,
    });
    if (!confirmed) return;
    ctx.clearSelection();
    void optimistic.run({
      message: tr("epic.done.bulkDeleted", { args: [n] }),
      intent: "primary",
      apply: () => ctx.optimistic.remove(deletable),
      commit: async () => {
        const outcome = await settleBulk(
          deletable.map((epic) => epic.id),
          (id, options) => epicApi.deleteEpic({ params: { id } }, options),
        );
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
      onCommitted: invalidateWork,
    });
  };

  const bulkShelve = async (
    selected: EpicResource[],
    ctx: BulkActionContext<EpicResource>,
  ) => {
    const shelvable = selected.filter(isShelvable);
    const skipped = selected.filter((epic) => !isShelvable(epic));
    const n = String(shelvable.length);
    const quests = shelvable.reduce((sum, epic) => sum + openQuestsOf(epic), 0);
    const description = [
      tr("epic.bulk.shelve.description", { args: [String(quests)] }),
      ...(skipped.length > 0
        ? [
            tr("epic.bulk.shelve.skipped", {
              args: [
                skipped
                  .map((epic) => `#E${epic.number} ${epic.title}`)
                  .join(", "),
              ],
            }),
          ]
        : []),
    ].join(" ");
    const confirmed = await dialog.confirm({
      title: tr("epic.bulk.shelve.title", { args: [n] }),
      description,
      confirmLabel: tr("epic.bulk.shelve.confirm", { args: [n] }),
      cancelLabel: tr("common.cancel"),
      destructive: true,
    });
    if (!confirmed) return;
    ctx.clearSelection();
    const handles = hidesShelved()
      ? [ctx.optimistic.remove(shelvable)]
      : shelvable.map((epic) =>
          ctx.optimistic.patch(epic, { ...epic, status: "shelved" }),
        );
    void optimistic.run({
      message: tr("epic.done.bulkShelved", { args: [n] }),
      apply: () => ({
        rollback: () => handles.forEach((h) => h.rollback()),
        settle: () => handles.forEach((h) => h.settle()),
      }),
      commit: async () => {
        const outcome = await settleBulk(
          shelvable.map((epic) => epic.id),
          (id, options) => epicApi.shelveEpic({ params: { id } }, options),
        );
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
      onCommitted: invalidateWork,
    });
  };

  const bulkUnshelve = (
    selected: EpicResource[],
    ctx: BulkActionContext<EpicResource>,
  ) => {
    const shelved = selected.filter((epic) => epic.status === "shelved");
    const skipped = selected.length - shelved.length;
    ctx.clearSelection();
    const handles = shelved.map((epic) =>
      ctx.optimistic.patch(epic, {
        ...epic,
        status: epic.startedAt ? "in_progress" : "draft",
      }),
    );
    void optimistic.run({
      message: tr("epic.done.bulkUnshelved", {
        args: [String(shelved.length)],
      }),
      description:
        skipped > 0
          ? tr("epic.bulk.unshelve.skipped", { args: [String(skipped)] })
          : undefined,
      apply: () => ({
        rollback: () => handles.forEach((h) => h.rollback()),
        settle: () => handles.forEach((h) => h.settle()),
      }),
      commit: async () => {
        const outcome = await settleBulk(
          shelved.map((epic) => epic.id),
          (id, options) => epicApi.unshelveEpic({ params: { id } }, options),
        );
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
      onCommitted: invalidateWork,
    });
  };

  const busy = setReleaseAction.loading || bulkReleaseAction.loading;

  const bulkActions: Array<
    BulkAction<EpicResource> | BulkMenuAction<EpicResource>
  > = [];

  if (epicApi.updateEpic.can()) {
    bulkActions.push({
      icon: Flag,
      label: tr("board.bulk.release"),
      visible: () => !busy,
      items: () =>
        (releases ?? [])
          .filter((release) => !release.releasedAt)
          .map((release) => ({
            label: releaseLabel(release),
            onClick: (selected, ctx) =>
              void bulkReleaseAction.run(release, selected, ctx),
          })),
    });
  }

  if (epicApi.setEpicStatus.can()) {
    bulkActions.push({
      icon: Play,
      label: tr("epic.status.actions.markReady"),
      visible: (selected) =>
        !busy &&
        selected.length > 0 &&
        selected.every((epic) => epic.status === "draft"),
      onClick: (selected, ctx) => bulkReady(selected, ctx),
    });
  }

  if (epicApi.shelveEpic.can()) {
    bulkActions.push({
      icon: Archive,
      label: tr("epic.status.actions.shelve"),
      visible: (selected) => !busy && selected.some(isShelvable),
      onClick: (selected, ctx) => void bulkShelve(selected, ctx),
    });
  }

  if (epicApi.unshelveEpic.can()) {
    bulkActions.push({
      icon: ArchiveRestore,
      label: tr("epic.status.actions.unshelve"),
      visible: (selected) =>
        !busy && selected.some((epic) => epic.status === "shelved"),
      onClick: (selected, ctx) => bulkUnshelve(selected, ctx),
    });
  }

  if (epicApi.deleteEpic.can()) {
    bulkActions.push({
      icon: Trash2,
      label: tr("board.bulk.delete"),
      destructive: true,
      visible: (selected) => !busy && selected.some(isDeletable),
      onClick: (selected, ctx) => void bulkDelete(selected, ctx),
    });
  }

  return {
    setReleaseAction,
    setStatus,
    shelve,
    unshelve,
    remove,
    busy,
    bulkActions,
  };
};
