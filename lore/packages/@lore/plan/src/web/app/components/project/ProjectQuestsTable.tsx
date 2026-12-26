import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  useClipboard,
} from "@alepha/ui";
import { DataTable, type RowActionContext } from "@alepha/ui/table";
import {
  currentProjectAtom,
  formatReference,
  PinnedPromptsButton,
  usePinnedPrompts,
  useProjectUsers,
  useUserPreferenceStorage,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import {
  Archive,
  ArchiveRestore,
  Flag,
  FlagOff,
  Hash,
  Pencil,
  Plus,
  Signature,
  Trash,
} from "lucide-react";
import { useCallback, useState } from "react";

import type { QuestController } from "../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../api/schemas/questResourceSchema.ts";
import { currentAreasAtom } from "../../atoms/currentAreasAtom.ts";
import { currentEpicsAtom } from "../../atoms/currentEpicsAtom.ts";
import { currentReleasesAtom } from "../../atoms/currentReleasesAtom.ts";
import { questPromptItem } from "./prompts/questPromptItem.ts";
import QuestCreate from "./quest/QuestCreate.tsx";
import { NO_TAGS } from "./questTablePresets.ts";
import { releaseRowMenu } from "./releaseRowMenu.ts";
import { useReleaseLabel } from "./releases/useReleaseLabel.ts";
import { useQuestTableActions } from "./useQuestTableActions.ts";
import { useQuestTableColumns } from "./useQuestTableColumns.tsx";
import { useQuestTableFilters } from "./useQuestTableFilters.ts";

/**
 * The quests table, the Quests page's List view. `/quests` shows it or the
 * board by `questsViewAtom` (`ProjectQuestsView`), and the layout above both
 * (`QuestsPlate`) draws the tabs.
 */
const ProjectQuestsTable = () => {
  const [project] = useStore(currentProjectAtom);
  const [currentAreas] = useStore(currentAreasAtom);
  const [releases] = useStore(currentReleasesAtom);
  const releaseLabel = useReleaseLabel();
  const [epics] = useStore(currentEpicsAtom);
  const pins = usePinnedPrompts();
  const questApi = useClient<QuestController>();
  const router = useRouter();
  const { tr } = useI18n();
  const { copy: writeClipboard } = useClipboard();
  const users = useProjectUsers();
  const auth = useAuth();
  const persistenceKey = project ? `lor.board.${project.id}` : undefined;
  const preferences = useUserPreferenceStorage(persistenceKey);
  const [editing, setEditing] = useState<QuestResource | undefined>();
  const [reload, setReload] = useState(0);
  const [presetsReload, setPresetsReload] = useState(0);
  const refreshPresets = () => setPresetsReload((n) => n + 1);
  const bumpReload = useCallback(() => setReload((n) => n + 1), []);
  const [creating, setCreating] = useState(false);

  const knownTags =
    useQuery(
      {
        key: ["quest-tags", project?.id],
        enabled: !!project?.id,
        handler: () =>
          questApi.listQuestTags({
            query: { projectId: project?.id as number },
          }),
        onError: () => {},
      },
      [questApi, project?.id],
    ).data ?? NO_TAGS;

  const presetCounts = useQuery(
    {
      key: ["quest-presets", project?.id, reload, presetsReload],
      enabled: !!project?.id,
      keepPreviousData: true,
      refetchOnFocus: true,
      staleTime: [10, "seconds"],
      handler: () =>
        questApi.getQuestPresets({
          params: { projectId: project?.id as number },
        }),
      onError: () => {},
    },
    [questApi, project?.id, reload, presetsReload],
  ).data;

  const {
    setReleaseAction,
    accept,
    shelve,
    unshelve,
    remove,
    busy,
    bulkActions,
  } = useQuestTableActions({
    project,
    releases,
    users,
    refreshPresets,
    bumpReload,
  });

  const { filterFields, seedKey, presetItems, liveEnabled } =
    useQuestTableFilters({
      project,
      currentAreas,
      releases,
      epics,
      knownTags,
      users,
      currentUserId: auth.user?.id,
      presetCounts,
    });

  const columns = useQuestTableColumns({
    releases,
    epics,
    users,
    liveEnabled,
  });

  if (!project) return null;

  if (!preferences.ready) {
    // A placeholder, replaced whole (filter bar and any popup open in it)
    // once the saved table state arrives: `aria-busy` says so, to assistive
    // technology and to a spec that must not open a filter on it (#Q5763).
    return (
      <div
        data-testid="quests-table"
        aria-busy="true"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <DataTable<QuestResource, typeof filterFields>
          flat
          className="min-h-0 flex-1"
          data={[]}
          loading
          columns={columns}
          bulkActions={bulkActions}
          filters={{
            fields: filterFields,
            presets: {
              items: presetItems,
              all: {
                label: tr("quest.presets.all"),
                hint: tr("quest.presets.all.hint"),
              },
            },
          }}
          actions={[
            {
              icon: Plus,
              label: tr("project.menu.create-quest"),
              disabled: true,
              onClick: () => {},
            },
          ]}
          toolbar={<PinnedPromptsButton page="quests" size="icon-lg" />}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="quests-table"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <DataTable<QuestResource, typeof filterFields>
        flat
        key={`${project.id}:${seedKey}`}
        className="min-h-0 flex-1"
        emptyMessage={tr("common.noResults")}
        persistenceKey={persistenceKey}
        persistenceStorage={preferences.storage}
        refreshSignal={reload}
        refreshOnFocus
        bulkActions={bulkActions}
        actions={[
          {
            icon: Plus,
            label: tr("project.menu.create-quest"),
            disabled: !questApi.createQuest.can(),
            onClick: () => setCreating(true),
          },
        ]}
        toolbar={<PinnedPromptsButton page="quests" size="icon-lg" />}
        filters={{
          fields: filterFields,
          fromQuery: true,
          presets: {
            items: presetItems,
            all: {
              label: tr("quest.presets.all"),
              hint: tr("quest.presets.all.hint"),
            },
          },
        }}
        fetch={async ({ page, size, sort, filters: f }) => {
          const list = (values: string[] | undefined): string | undefined =>
            values && values.length > 0 ? values.join(",") : undefined;
          return questApi.getQuests({
            params: { projectId: project.id },
            query: {
              page,
              size,
              sort,
              search: f?.search || undefined,
              status: list(f?.status),
              area: list(f?.area),
              tag: list(f?.tag),
              statusOp: f?.statusOp,
              tagOp: f?.tagOp,
              releaseId: list(f?.release),
              epicId: list(f?.epic),
              assignee: f?.assignee,
              priority: list(f?.priority),
              staleDays: f?.stale ? Number(f.stale) : undefined,
              completedDays: f?.completed ? Number(f.completed) : undefined,
              live: f?.live,
              withLive: liveEnabled || undefined,
            },
          });
        }}
        onRowHover={(quest) => {
          if (quest) {
            router.prefetch("projectQuest", {
              params: {
                projectSlug: router.state.params.projectSlug,
                shortId: String(quest.shortId),
              },
            });
          }
        }}
        onRowClick={(quest) =>
          router.push("projectQuest", {
            params: {
              projectSlug: router.state.params.projectSlug,
              shortId: String(quest.shortId),
            },
          })
        }
        columns={columns}
        rowActions={(quest) => [
          {
            icon: Hash,
            label: tr("board.action.copyId"),
            onClick: async () => {
              const reference = formatReference("quest", quest.shortId);
              await writeClipboard(reference, {
                copiedMessage: tr("board.action.copiedId", {
                  args: [reference],
                }),
                errorMessage: tr("board.action.copyIdError"),
              });
            },
          },
          ...pins.rowGroup<QuestResource>("quest", questPromptItem(quest, tr)),
          ...(questApi.updateQuestById.can() &&
          releaseRowMenu(releases, quest.releaseId).options.length > 0
            ? [
                {
                  icon: Flag,
                  label: tr("board.action.setRelease"),
                  children: [
                    ...releaseRowMenu(releases, quest.releaseId).options.map(
                      (release) => ({
                        icon: Flag,
                        label: releaseLabel(release),
                        checked: (row: QuestResource) =>
                          row.releaseId === release.id,
                        disabled: () =>
                          busy ||
                          releaseRowMenu(releases, quest.releaseId).locked,
                        onClick: (
                          row: QuestResource,
                          { refresh }: { refresh: () => void },
                        ) =>
                          void setReleaseAction.run(row, release.id, refresh),
                      }),
                    ),
                    {
                      icon: FlagOff,
                      label: tr("board.action.noRelease"),
                      checked: (row: QuestResource) => row.releaseId == null,
                      disabled: () =>
                        busy ||
                        releaseRowMenu(releases, quest.releaseId).locked,
                      onClick: (
                        row: QuestResource,
                        { refresh }: { refresh: () => void },
                      ) => void setReleaseAction.run(row, null, refresh),
                    },
                  ],
                },
              ]
            : []),
          ...(questApi.updateQuestById.can()
            ? [
                {
                  icon: Pencil,
                  label: tr("board.action.editQuest"),
                  onClick: () => setEditing(quest),
                },
              ]
            : []),
          ...(!quest.acceptedAt &&
          !quest.draftAt &&
          (!quest.acceptedBy || quest.acceptedBy === auth.user?.id) &&
          questApi.acceptQuest.can()
            ? [
                {
                  icon: Signature,
                  // Refused while its release waits for another (#Q6321):
                  // the entry says so instead.
                  label: quest.metadata.waitsForRelease
                    ? tr("quest.view.accept.waitsForRelease", {
                        args: [quest.metadata.waitsForRelease.predecessor],
                      })
                    : tr("board.action.acceptQuest"),
                  disabled: () => busy || !!quest.metadata.waitsForRelease,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => accept(quest, ctx),
                },
              ]
            : []),
          ...(!quest.shelvedAt && questApi.shelveQuest.can()
            ? [
                {
                  icon: Archive,
                  label: tr("board.action.shelveQuest"),
                  disabled: () => busy,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => shelve(quest, ctx),
                },
              ]
            : []),
          ...(quest.shelvedAt && questApi.unshelveQuest.can()
            ? [
                {
                  icon: ArchiveRestore,
                  label: tr("board.action.unshelveQuest"),
                  disabled: () => busy,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => unshelve(quest, ctx),
                },
              ]
            : []),
          ...(questApi.deleteQuest.can()
            ? [
                {
                  icon: Trash,
                  label: tr("board.action.deleteQuest"),
                  destructive: true,
                  disabled: () => busy,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => void remove(quest, ctx),
                },
              ]
            : []),
        ]}
      />

      <Sheet
        open={editing !== undefined || creating}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(undefined);
            setCreating(false);
          }
        }}
      >
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-[50vw]"
        >
          <SheetHeader className="shrink-0">
            <SheetTitle>
              {editing
                ? tr("quest.create.update")
                : tr("project.menu.create-quest")}
            </SheetTitle>
          </SheetHeader>
          {editing || creating ? (
            <QuestCreate
              project={project}
              quest={editing}
              onSubmit={() => {
                setEditing(undefined);
                setCreating(false);
                bumpReload();
              }}
              onCreated={() => undefined}
            />
          ) : null}
        </SheetContent>
      </Sheet>
      {pins.dialog}
    </div>
  );
};

export default ProjectQuestsTable;
