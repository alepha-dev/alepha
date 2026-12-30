import { Badge, cn, TimeAgo } from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type DataTableFilterValues,
  type RowActionContext,
} from "@alepha/ui/table";
import {
  currentProjectAtom,
  formatReference,
  PinnedPromptsButton,
  usePinnedPrompts,
} from "@lore/core/web";
import { type Page, z } from "alepha";
import { useAlepha, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  Archive,
  ArchiveRestore,
  CircleDot,
  Flag,
  FlagOff,
  MessageCircleQuestion,
  OctagonAlert,
  Play,
  Plus,
  Trash2,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { useRef, useState } from "react";

import type { EpicController } from "../../../../../api/controllers/EpicController.ts";
import {
  type EpicResource,
  epicResourceSchema,
} from "../../../../../api/schemas/epicResourceSchema.ts";
import { QUEST_RELEASE_NONE } from "../../../../../api/schemas/questReleaseFilter.ts";
import { currentEpicCountAtom } from "../../../atoms/currentEpicCountAtom.ts";
import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";
import { epicPromptItem } from "../prompts/epicPromptItem.ts";
import { releaseRowMenu } from "../releaseRowMenu.ts";
import { useReleaseLabel } from "../releases/useReleaseLabel.ts";
import EpicCreateSheet from "./EpicCreateSheet.tsx";
import {
  epicStatusChip,
  isDeletable,
  STATUS_ICONS,
  STATUS_LABEL_KEYS,
  STATUS_TONE,
} from "./epicStatus.ts";
import {
  EPIC_PRESETS,
  type EpicPresetCounts,
  epicPresetCounts,
  REVIEW_BADGE_CLASS,
  reviewBadgeText,
  sortEpics,
} from "./projectEpicsModel.ts";
import ProjectEpicsProgress from "./ProjectEpicsProgress.tsx";
import { useEpicTableActions } from "./useEpicTableActions.ts";

/**
 * The Epics list, built on {@link DataTable}.
 */
const ProjectEpics = () => {
  const { tr } = useI18n();
  const router = useRouter();
  const epicApi = useClient<EpicController>();
  const [project] = useStore(currentProjectAtom);
  const [releases] = useStore(currentReleasesAtom);
  const releaseLabel = useReleaseLabel();
  const pins = usePinnedPrompts();
  const alepha = useAlepha();

  const statusFilter = useRef<EpicResource["status"][]>([]);
  const hidesShelved = () =>
    statusFilter.current.length > 0 &&
    !statusFilter.current.includes("shelved");

  const [createOpen, setCreateOpen] = useState(false);
  const [presetCounts, setPresetCounts] = useState<EpicPresetCounts>();
  const [reload, setReload] = useState(0);

  const {
    setReleaseAction,
    setStatus,
    shelve,
    unshelve,
    remove,
    busy,
    bulkActions,
  } = useEpicTableActions({
    project,
    releases,
    hidesShelved,
  });

  if (!project) {
    return null;
  }

  const releaseOptions = [
    {
      value: QUEST_RELEASE_NONE,
      label: tr("board.filter.noRelease"),
    },
    ...(releases ?? []).map((release) => ({
      value: String(release.id),
      label: releaseLabel(release),
    })),
  ];

  const filterFields = {
    search: { preset: "search", keepOnPreset: true },
    status: {
      schema: z.array(epicResourceSchema.shape.status),
      label: tr("epic.filter.status"),
      icon: CircleDot,
      optionLabel: (status: EpicResource["status"]) =>
        tr(STATUS_LABEL_KEYS[status]),
      control: {
        clearLabel: tr("epic.filter.allStatuses"),
      },
    },
    release: {
      schema: z.array(z.string()),
      label: tr("board.filter.release"),
      icon: Flag,
      items: releaseOptions,
      hidden: (releases ?? []).length === 0,
      keepOnPreset: true,
      control: {
        clearLabel: tr("board.filter.allReleases"),
      },
    },
    reviews: {
      schema: z.enum(["open"]),
      label: tr("epic.filter.reviews"),
      icon: MessageCircleQuestion,
      optionLabel: () => tr("epic.filter.reviews.open"),
    },
  } satisfies DataTableFilterFields;

  const fetchEpics = async ({
    page,
    size,
    sort,
    filters,
  }: {
    page: number;
    size: number;
    sort?: string;
    filters?: DataTableFilterValues<typeof filterFields>;
  }): Promise<Page<EpicResource>> => {
    const needle = (filters?.search ?? "").trim().toLowerCase();
    const all = await epicApi.getEpics({
      params: { projectId: project.id },
      query: { brief: !needle },
    });

    alepha.store.set(currentEpicCountAtom, {
      count: all.filter((epic) => epic.status === "draft").length,
    });
    const picked = filters?.release ?? [];
    const wantsUnattached = picked.includes(QUEST_RELEASE_NONE);
    const wantedIds = new Set(
      picked.filter((v) => v !== QUEST_RELEASE_NONE).map(Number),
    );
    const kept = all.filter((epic) => {
      if (picked.length > 0) {
        const match =
          epic.releaseId != null
            ? wantedIds.has(epic.releaseId)
            : wantsUnattached;
        if (!match) return false;
      }
      if (!needle) return true;
      return (
        epic.title.toLowerCase().includes(needle) ||
        epic.description.toLowerCase().includes(needle) ||
        String(epic.number) === needle.replace(/^#e?/, "")
      );
    });

    const counts = epicPresetCounts(kept);
    setPresetCounts((previous) =>
      previous && JSON.stringify(previous) === JSON.stringify(counts)
        ? previous
        : counts,
    );

    const statuses = filters?.status ?? [];
    statusFilter.current = statuses;
    const openReviews = filters?.reviews === "open";
    const rows = sortEpics(
      kept.filter((epic) => {
        if (statuses.length > 0 && !statuses.includes(epic.status)) {
          return false;
        }
        if (openReviews && (epic.openQuestions ?? 0) === 0) return false;
        return true;
      }),
      sort,
      releases,
    );

    const offset = page * size;
    const content = rows.slice(offset, offset + size);
    return {
      content,
      page: {
        number: page,
        size,
        offset,
        numberOfElements: content.length,
        totalElements: rows.length,
        totalPages: Math.max(1, Math.ceil(rows.length / size)),
        isEmpty: content.length === 0,
        isFirst: page === 0,
        isLast: offset + size >= rows.length,
      },
    };
  };

  const presetItems = EPIC_PRESETS.map((preset) => ({
    key: preset.key,
    label: tr(`epic.presets.${preset.key}`),
    hint: tr(`epic.presets.${preset.key}.hint`),
    icon: preset.icon,
    group: preset.group,
    tone: preset.tone,
    count: preset.quiet ? undefined : presetCounts?.[preset.key],
    values: preset.values,
  }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DataTable<EpicResource, typeof filterFields>
        flat
        className="min-h-0 flex-1"
        persistenceKey={`lor.epics.${project.id}`}
        refreshOnFocus
        bulkActions={bulkActions}
        defaultSort={{ field: "updatedAt", direction: "desc" }}
        emptyMessage={tr("epic.list.empty")}
        noMatchState={{ title: tr("epic.list.noMatch") }}
        refreshSignal={reload}
        filters={{
          fields: filterFields,
          fromQuery: true,
          presets: {
            items: presetItems,
            all: {
              label: tr("epic.presets.all"),
              hint: tr("epic.presets.all.hint"),
            },
          },
        }}
        fetch={fetchEpics}
        onRowHover={(epic) => {
          if (epic) {
            router.prefetch("projectEpic", {
              params: {
                projectSlug: router.state.params.projectSlug,
                epicNumber: String(epic.number),
              },
            });
          }
        }}
        onRowClick={(epic) =>
          router.push("projectEpic", {
            params: {
              projectSlug: router.state.params.projectSlug,
              epicNumber: String(epic.number),
            },
          })
        }
        toolbar={<PinnedPromptsButton page="epics" size="icon-lg" />}
        actions={[
          {
            icon: Plus,
            label: tr("epic.create"),
            onClick: () => setCreateOpen(true),
          },
        ]}
        columns={{
          status: {
            label: tr("epic.list.column.status"),
            sortable: true,
            mobile: "badge",
            className: "w-32 pl-4",
            cell: (epic) => {
              const chip = epicStatusChip(epic);
              const Icon = chip.icon;
              return (
                <Badge
                  variant="tint"
                  tone={chip.tone}
                  data-testid={`epic-status-${epic.number}`}
                >
                  <Icon className="size-3" />
                  {tr(chip.labelKey)}
                </Badge>
              );
            },
          },
          title: {
            label: tr("epic.list.column.title"),
            sortable: true,
            mobile: "title",
            className: "w-full max-w-0 min-w-48",
            cell: (epic) => (
              <div className="flex flex-col overflow-hidden whitespace-nowrap">
                <div
                  className="flex items-baseline gap-2"
                  data-testid={`epic-title-line-${epic.number}`}
                >
                  <Link
                    href={router.path("projectEpic", {
                      params: {
                        projectSlug: router.state.params.projectSlug,
                        epicNumber: String(epic.number),
                      },
                    })}
                    onClick={(e) => e.stopPropagation()}
                    className="min-w-0 truncate text-sm font-medium"
                    title={`${formatReference("epic", epic.number)} - ${epic.title}`}
                  >
                    {formatReference("epic", epic.number)}{" "}
                    <span className="text-muted-foreground">-</span>{" "}
                    {epic.title}
                  </Link>
                  {(epic.status === "draft" || epic.status === "ready") &&
                  (epic.openBlockers ?? 0) > 0 ? (
                    <span
                      className={cn(REVIEW_BADGE_CLASS, "text-danger-text")}
                      data-testid={`epic-open-blockers-${epic.number}`}
                      data-count={epic.openBlockers}
                      title={reviewBadgeText(
                        tr,
                        "openBlockers",
                        epic.openBlockers!,
                      )}
                    >
                      <OctagonAlert aria-hidden="true" className="size-3" />
                      <span className="max-md:sr-only">
                        {reviewBadgeText(
                          tr,
                          "openBlockers",
                          epic.openBlockers!,
                        )}
                      </span>
                    </span>
                  ) : (epic.status === "draft" || epic.status === "ready") &&
                    (epic.openQuestions ?? 0) > 0 ? (
                    <span
                      className={cn(REVIEW_BADGE_CLASS, "text-warning-text")}
                      data-testid={`epic-open-questions-${epic.number}`}
                      data-count={epic.openQuestions}
                      title={reviewBadgeText(
                        tr,
                        "openQuestions",
                        epic.openQuestions!,
                      )}
                    >
                      <TriangleAlert aria-hidden="true" className="size-3" />
                      <span className="max-md:sr-only">
                        {reviewBadgeText(
                          tr,
                          "openQuestions",
                          epic.openQuestions!,
                        )}
                      </span>
                    </span>
                  ) : null}
                </div>
                {epic.description ? (
                  <span className="text-muted-foreground truncate text-xs">
                    {epic.description}
                  </span>
                ) : null}
              </div>
            ),
          },
          progress: {
            label: tr("epic.list.column.progress"),
            mobile: "body",
            className: "w-56",
            cell: (epic) => <ProjectEpicsProgress epic={epic} />,
          },
          releaseId: {
            label: tr("epic.list.column.release"),
            sortable: true,
            mobile: "badge",
            className: "w-32",
            cell: (epic) => {
              const release = releases?.find((r) => r.id === epic.releaseId);
              if (!release) return null;
              return (
                <Badge variant="outline" className="font-mono">
                  <Flag className="size-3" />
                  {release.tag ?? release.title}
                </Badge>
              );
            },
          },
          dependsOnNumber: {
            label: tr("epic.list.column.dependsOn"),
            sortable: true,
            defaultHidden: true,
            mobile: "badge",
            className: "w-32",
            cell: (epic) => {
              if (
                epic.dependsOnNumber === undefined ||
                epic.dependsOnStatus === undefined
              ) {
                return null;
              }
              const Icon = STATUS_ICONS[epic.dependsOnStatus];
              return (
                <Link
                  href={router.path("projectEpic", {
                    params: {
                      projectSlug: router.state.params.projectSlug,
                      epicNumber: String(epic.dependsOnNumber),
                    },
                  })}
                  onClick={(e) => e.stopPropagation()}
                  title={tr(STATUS_LABEL_KEYS[epic.dependsOnStatus])}
                >
                  <Badge
                    variant="tint"
                    tone={STATUS_TONE[epic.dependsOnStatus]}
                    className="font-mono"
                  >
                    <Icon className="size-3" />
                    {formatReference("epic", epic.dependsOnNumber)}
                  </Badge>
                </Link>
              );
            },
          },
          reviewCount: {
            label: tr("epic.list.column.reviews"),
            sortable: true,
            mobile: "detail",
            className: "w-24",
            cell: (epic) =>
              (epic.reviewCount ?? 0) > 0 ? (
                <span
                  className="tabular-nums"
                  data-testid={`epic-review-count-${epic.number}`}
                >
                  {epic.reviewCount}
                </span>
              ) : (
                <span
                  className="text-muted-foreground"
                  title={tr("epic.list.neverReviewed")}
                  data-testid={`epic-review-count-${epic.number}`}
                >
                  -
                </span>
              ),
          },
          updatedAt: {
            label: tr("epic.list.column.updated"),
            sortable: true,
            mobile: "meta",
            className: "w-32",
            cell: (epic) => (
              <TimeAgo
                value={epic.updatedAt}
                className="text-muted-foreground whitespace-nowrap"
              />
            ),
          },
        }}
        rowActions={(epic) => [
          ...(epic.status === "draft" && epicApi.setEpicStatus.can()
            ? [
                {
                  icon: Play,
                  label: tr("epic.status.actions.markReady"),
                  separatorAfter: true,
                  disabled: () => busy,
                  onClick: (
                    row: EpicResource,
                    ctx: RowActionContext<EpicResource>,
                  ) => setStatus(row, "ready", ctx),
                },
              ]
            : []),
          ...(epic.status === "ready" && epicApi.setEpicStatus.can()
            ? [
                {
                  icon: Undo2,
                  label: tr("epic.status.actions.backToDraft"),
                  separatorAfter: true,
                  disabled: () => busy,
                  onClick: (
                    row: EpicResource,
                    ctx: RowActionContext<EpicResource>,
                  ) => setStatus(row, "draft", ctx),
                },
              ]
            : []),
          ...pins.rowGroup<EpicResource>("epic", epicPromptItem(epic, tr)),
          ...(epicApi.updateEpic.can() &&
          releaseRowMenu(releases, epic.releaseId).options.length > 0
            ? [
                {
                  icon: Flag,
                  label: tr("epic.action.setRelease"),
                  children: [
                    ...releaseRowMenu(releases, epic.releaseId).options.map(
                      (release) => ({
                        icon: Flag,
                        label: releaseLabel(release),
                        checked: (row: EpicResource) =>
                          row.releaseId === release.id,
                        disabled: () =>
                          busy ||
                          releaseRowMenu(releases, epic.releaseId).locked,
                        onClick: (
                          row: EpicResource,
                          { refresh }: { refresh: () => void },
                        ) =>
                          void setReleaseAction.run(row, release.id, refresh),
                      }),
                    ),
                    {
                      icon: FlagOff,
                      label: tr("epic.aside.release.none"),
                      checked: (row: EpicResource) => row.releaseId == null,
                      disabled: () =>
                        busy || releaseRowMenu(releases, epic.releaseId).locked,
                      onClick: (
                        row: EpicResource,
                        { refresh }: { refresh: () => void },
                      ) => void setReleaseAction.run(row, null, refresh),
                    },
                  ],
                },
              ]
            : []),
          ...(epic.status !== "completed" &&
          epic.status !== "shelved" &&
          epicApi.shelveEpic.can()
            ? [
                {
                  icon: Archive,
                  label: tr("epic.status.actions.shelve"),
                  disabled: () => busy,
                  onClick: (
                    row: EpicResource,
                    ctx: RowActionContext<EpicResource>,
                  ) => shelve(row, ctx),
                },
              ]
            : []),
          ...(epic.status === "shelved" && epicApi.unshelveEpic.can()
            ? [
                {
                  icon: ArchiveRestore,
                  label: tr("epic.status.actions.unshelve"),
                  disabled: () => busy,
                  onClick: (
                    row: EpicResource,
                    ctx: RowActionContext<EpicResource>,
                  ) => unshelve(row, ctx),
                },
              ]
            : []),
          ...(isDeletable(epic)
            ? [
                {
                  icon: Trash2,
                  label: tr("epic.action.delete"),
                  destructive: true,
                  disabled: () => busy,
                  onClick: (
                    row: EpicResource,
                    ctx: RowActionContext<EpicResource>,
                  ) => void remove(row, ctx),
                },
              ]
            : []),
        ]}
      />

      <EpicCreateSheet
        projectId={project.id}
        open={createOpen}
        onOpenChange={setCreateOpen}
        onSubmit={() => {
          setCreateOpen(false);
          setReload((n) => n + 1);
        }}
      />
      {pins.dialog}
    </div>
  );
};

export default ProjectEpics;
