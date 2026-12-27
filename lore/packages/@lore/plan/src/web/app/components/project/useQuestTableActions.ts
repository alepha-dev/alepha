import {
  useClipboard,
  useDialog,
  useOptimisticWrite,
  useToast,
} from "@alepha/ui";
import type {
  BulkAction,
  BulkActionContext,
  BulkMenuAction,
  RowActionContext,
} from "@alepha/ui/table";
import type { ProjectResource } from "@lore/core/schemas";
import {
  displayName,
  formatReference,
  settleBulk,
  useBulkReport,
  useProjectExport,
  type useProjectUsers,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useAction, useClient, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  Archive,
  ArchiveRestore,
  Download,
  Flag,
  Hash,
  Milestone,
  Play,
  Trash,
  UserPlus,
} from "lucide-react";

import type { EpicController } from "../../../../api/controllers/EpicController.ts";
import type { QuestController } from "../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../api/schemas/questResourceSchema.ts";
import type { ReleaseResource } from "../../../../api/schemas/releaseResourceSchema.ts";
import { useQuestMutations } from "../shared/useQuestMutations.ts";
import { useReleaseLabel } from "./releases/useReleaseLabel.ts";

export interface UseQuestTableActionsInput {
  project?: ProjectResource;
  releases?: ReleaseResource[];
  users: ReturnType<typeof useProjectUsers>;
  refreshPresets: () => void;
  bumpReload: () => void;
}

/**
 * Owns row and bulk mutations for `ProjectQuestsTable` (#Q5479): optimistic
 * accept/shelve/unshelve/delete, release assignment, bulk ready/assign/epic/export,
 * and the shared `busy` flag that gates row and bulk actions while a write runs.
 */
export const useQuestTableActions = (input: UseQuestTableActionsInput) => {
  const questApi = useClient<QuestController>();
  const epicApi = useClient<EpicController>();
  const exporter = useProjectExport();
  const questMutations = useQuestMutations();
  const reportBulk = useBulkReport();
  const dateFormatter = useInject(DateTimeProvider);
  const { tr } = useI18n();
  const toaster = useToast();
  const optimistic = useOptimisticWrite();
  const { copy: writeClipboard } = useClipboard();
  const dialog = useDialog();

  const { project, releases, users, refreshPresets, bumpReload } = input;
  const releaseLabel = useReleaseLabel();

  const setReleaseAction = useAction<
    [quest: QuestResource, releaseId: number | null, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, quest, releaseId, refresh) => {
        await questApi.updateQuestById({
          params: { id: quest.id },
          body: { releaseId },
        });
        refresh();
        refreshPresets();
      },
      invalidates: project ? [["quest", project.id]] : undefined,
    },
    [questApi, project],
  );

  const ref = (quest: QuestResource) => formatReference("quest", quest.shortId);

  const accept = (quest: QuestResource, ctx: RowActionContext<QuestResource>) =>
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.accepted", { args: [ref(quest)] }),
      apply: () =>
        ctx.optimistic.patch(quest, {
          ...quest,
          acceptedAt: dateFormatter.nowISOString(),
          metadata: { ...quest.metadata, status: "in_progress" },
        }),
      commit: () => questMutations.accept(quest.id),
    });

  const shelve = (
    quest: QuestResource,
    ctx: RowActionContext<QuestResource>,
  ) => {
    void questApi
      .getQuestLine({ params: { id: quest.id } })
      .then((line) =>
        line.dependents
          .filter((d) => !d.completedAt)
          .map((d) => formatReference("quest", d.shortId)),
      )
      .then((blocked) => {
        if (blocked.length > 0) {
          toaster.warning(
            tr("board.done.blocks", { args: [blocked.join(", ")] }),
          );
        }
      })
      .catch(() => null);
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.shelved", { args: [ref(quest)] }),
      apply: () => ctx.optimistic.remove(quest),
      commit: () => questMutations.shelve(quest.id),
    });
  };

  const unshelve = (
    quest: QuestResource,
    ctx: RowActionContext<QuestResource>,
  ) =>
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.unshelved", { args: [ref(quest)] }),
      apply: () => ctx.optimistic.remove(quest),
      commit: () => questMutations.unshelve(quest.id),
    });

  const remove = async (
    quest: QuestResource,
    ctx: RowActionContext<QuestResource>,
  ) => {
    const confirmed = await dialog.confirm({
      title: tr("board.confirm-delete-title"),
      description: tr("board.confirm-delete-message"),
      destructive: true,
    });
    if (!confirmed) return;
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.deleted", { args: [ref(quest)] }),
      intent: "primary",
      apply: () => ctx.optimistic.remove(quest),
      commit: () => questMutations.remove(quest.id),
    });
  };

  const count = (ids: number[]) => String(ids.length);

  const shelveMany = (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    const eligible = selected.filter(
      (quest) => !quest.completedAt && !quest.shelvedAt,
    );
    const skipped = selected.length - eligible.length;
    if (eligible.length === 0) {
      toaster.error(tr("board.bulk.shelve.none"));
      return;
    }
    const ids = eligible.map((quest) => quest.id);
    ctx.clearSelection();
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.bulkShelved", { args: [count(ids)] }),
      description:
        skipped > 0
          ? tr("board.bulk.shelve.skipped", { args: [String(skipped)] })
          : undefined,
      apply: () => ctx.optimistic.remove(eligible),
      commit: async () => {
        const outcome = await questMutations.shelveMany(ids);
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
    });
  };

  const unshelveMany = (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    const eligible = selected.filter((quest) => quest.shelvedAt);
    const skipped = selected.length - eligible.length;
    if (eligible.length === 0) {
      toaster.error(tr("board.bulk.unshelve.none"));
      return;
    }
    const ids = eligible.map((quest) => quest.id);
    ctx.clearSelection();
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.bulkUnshelved", { args: [count(ids)] }),
      description:
        skipped > 0
          ? tr("board.bulk.unshelve.skipped", { args: [String(skipped)] })
          : undefined,
      apply: () => ctx.optimistic.remove(eligible),
      commit: async () => {
        const outcome = await questMutations.unshelveMany(ids);
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
    });
  };

  const readyManyAction = useAction<
    [selected: QuestResource[], ctx: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, selected, ctx) => {
        const eligible = selected.filter(
          (quest) => quest.draftAt && !quest.epicId && !quest.shelvedAt,
        );
        const skipped = selected.length - eligible.length;
        const outcome = await questMutations.readyMany(
          eligible.map((quest) => quest.id),
        );
        reportBulk(
          outcome,
          tr("board.bulk.readied", { args: [count(outcome.done)] }),
          skipped > 0
            ? tr("board.bulk.ready.skipped", { args: [String(skipped)] })
            : undefined,
        );
        bumpReload();
        ctx.clearSelection();
      },
    },
    [questMutations, reportBulk, tr, bumpReload],
  );

  const attachToReleaseAction = useAction<
    [
      release: { id: number; tag?: string; title: string },
      selected: QuestResource[],
      ctx: BulkActionContext,
    ],
    void
  >(
    {
      handler: async (_ctx, release, selected, ctx) => {
        const outcome = await questMutations.attachToRelease(
          selected.map((quest) => quest.id),
          release.id,
        );
        reportBulk(
          outcome,
          tr("board.bulk.released", {
            args: [count(outcome.done), release.tag ?? release.title],
          }),
        );
        ctx.refresh();
        refreshPresets();
        ctx.clearSelection();
      },
    },
    [questMutations, reportBulk, tr],
  );

  const assignManyAction = useAction<
    [
      user: { id: string; label: string },
      selected: QuestResource[],
      ctx: BulkActionContext,
    ],
    void
  >(
    {
      handler: async (_ctx, user, selected, ctx) => {
        const outcome = await questMutations.assignMany(
          selected.map((quest) => quest.id),
          user.id,
        );
        reportBulk(
          outcome,
          tr("board.bulk.assigned", {
            args: [count(outcome.done), user.label],
          }),
        );
        ctx.refresh();
        refreshPresets();
        ctx.clearSelection();
      },
    },
    [questMutations, reportBulk, tr],
  );

  const createEpicAction = useAction<
    [title: string, selected: QuestResource[], ctx: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, title, selected, ctx) => {
        if (!project) return;
        const epic = await epicApi.createEpic({
          params: { projectId: project.id },
          body: { title },
        });
        const outcome = await settleBulk(
          selected.map((quest) => quest.id),
          (questId, options) =>
            epicApi.attachQuest(
              { params: { id: epic.id }, body: { questId } },
              options,
            ),
        );
        reportBulk(
          outcome,
          tr("board.bulk.epic.created", {
            args: [String(epic.number), count(outcome.done)],
          }),
        );
        ctx.refresh();
        refreshPresets();
        ctx.clearSelection();
      },
    },
    [epicApi, project?.id, reportBulk, tr],
  );

  const createEpicFor = async (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    const title = await dialog.prompt({
      title: tr("board.bulk.epic.title", { args: [String(selected.length)] }),
      description: tr("board.bulk.epic.description"),
      label: tr("board.bulk.epic.label"),
      validate: (value) =>
        value.trim().length < 3 || value.trim().length > 80
          ? tr("board.bulk.epic.invalid")
          : null,
    });
    if (title) void createEpicAction.run(title.trim(), selected, ctx);
  };

  const removeMany = async (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    const n = String(selected.length);
    const confirmed = await dialog.confirm({
      title: tr("board.bulk.delete.title", { args: [n] }),
      description: tr("board.confirm-delete-message"),
      confirmLabel: tr("board.bulk.delete.confirm", { args: [n] }),
      cancelLabel: tr("common.cancel"),
      destructive: true,
    });
    if (!confirmed) return;
    const ids = selected.map((quest) => quest.id);
    ctx.clearSelection();
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.bulkDeleted", { args: [count(ids)] }),
      intent: "primary",
      apply: () => ctx.optimistic.remove(selected),
      commit: async () => {
        const outcome = await questMutations.removeMany(ids);
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
    });
  };

  const busy =
    setReleaseAction.loading ||
    attachToReleaseAction.loading ||
    readyManyAction.loading ||
    assignManyAction.loading ||
    createEpicAction.loading;

  const bulkActions: Array<
    BulkAction<QuestResource> | BulkMenuAction<QuestResource>
  > = [];

  if (questApi.readyQuest.can()) {
    bulkActions.push({
      icon: Play,
      label: tr("board.bulk.ready"),
      visible: (selected) =>
        !busy &&
        selected.every((quest) => quest.draftAt) &&
        selected.some((quest) => !quest.epicId && !quest.shelvedAt),
      onClick: (selected, ctx) => void readyManyAction.run(selected, ctx),
    });
  }

  if (questApi.updateQuestById.can()) {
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
              void attachToReleaseAction.run(release, selected, ctx),
          })),
    });
  }

  if (questApi.assignQuest.can()) {
    bulkActions.push({
      icon: UserPlus,
      label: tr("board.bulk.assign"),
      visible: (selected) =>
        !busy && selected.every((quest) => !quest.acceptedBy),
      items: () =>
        users
          .filter((user) => user.assignable !== false)
          .map((user) => {
            const label = displayName(user, user.id);
            return {
              label,
              onClick: (selected, ctx) =>
                void assignManyAction.run(
                  { id: user.id, label },
                  selected,
                  ctx,
                ),
            };
          }),
    });
  }

  if (epicApi.createEpic.can() && epicApi.attachQuest.can()) {
    bulkActions.push({
      icon: Milestone,
      label: tr("board.bulk.epic"),
      visible: (selected) => !busy && selected.every((quest) => !quest.epicId),
      onClick: (selected, ctx) => void createEpicFor(selected, ctx),
    });
  }

  if (exporter.can) {
    bulkActions.push({
      icon: Download,
      label: tr("board.bulk.export"),
      visible: () => !busy && !exporter.run.loading,
      onClick: (selected) =>
        void exporter.run.run({
          kinds: ["quests"],
          filters: { quests: selected.map((quest) => quest.shortId) },
        }),
    });
  }

  // Copy selected quest references (#Q5524): needs no write permission and
  // keeps the selection intact, since nothing about the rows changed.
  bulkActions.push({
    icon: Hash,
    label: tr("board.action.copyId"),
    visible: () => !busy,
    onClick: (selected) => {
      const references = selected
        .map((quest) => formatReference("quest", quest.shortId))
        .join(", ");
      void writeClipboard(references, {
        copiedMessage: tr("board.action.copiedId", { args: [references] }),
        errorMessage: tr("board.action.copyIdError"),
      });
    },
  });

  if (questApi.shelveQuest.can()) {
    bulkActions.push({
      icon: Archive,
      label: tr("board.bulk.shelve"),
      visible: (selected) =>
        !busy && selected.some((quest) => !quest.shelvedAt),
      onClick: (selected, ctx) => shelveMany(selected, ctx),
    });
  }

  if (questApi.unshelveQuest.can()) {
    bulkActions.push({
      icon: ArchiveRestore,
      label: tr("board.bulk.unshelve"),
      visible: (selected) => !busy && selected.some((quest) => quest.shelvedAt),
      onClick: (selected, ctx) => unshelveMany(selected, ctx),
    });
  }

  if (questApi.deleteQuest.can()) {
    bulkActions.push({
      icon: Trash,
      label: tr("board.bulk.delete"),
      destructive: true,
      visible: () => !busy,
      onClick: (selected, ctx) => void removeMany(selected, ctx),
    });
  }

  return {
    setReleaseAction,
    accept,
    shelve,
    unshelve,
    remove,
    busy,
    bulkActions,
  };
};
