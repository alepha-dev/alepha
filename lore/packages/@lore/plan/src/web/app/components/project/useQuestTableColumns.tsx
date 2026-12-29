import {
  Badge,
  TimeAgo,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  UserAvatar,
} from "@alepha/ui";
import type { ColumnDef } from "@alepha/ui/table";
import {
  descriptionSnippet,
  displayName,
  formatReference,
  ProjectUserChip,
  type useProjectUsers,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Flag, Layers, Link2, Rocket } from "lucide-react";

import type {
  QuestResource,
  QuestStatus,
} from "../../../../api/schemas/questResourceSchema.ts";
import type { ReleaseResource } from "../../../../api/schemas/releaseResourceSchema.ts";
import QuestAssignee from "../shared/QuestAssignee.tsx";
import { holdReasonText } from "./quest/holdReasonText.ts";
import {
  QUEST_PRIORITY_ICONS,
  QUEST_PRIORITY_TONE,
  questStatusChip,
} from "./quest/questChips.ts";
import { formatQuestSize } from "./quest/questSize.ts";

export interface UseQuestTableColumnsInput {
  releases?: ReleaseResource[];
  epics?: Array<{ id: number; number: number; title: string }>;
  users: ReturnType<typeof useProjectUsers>;
  liveEnabled: boolean;
}

/**
 * Builds the `DataTable` column definitions for `ProjectQuestsTable` (#Q5479).
 */
export const useQuestTableColumns = (
  input: UseQuestTableColumnsInput,
): Record<string, ColumnDef<QuestResource>> => {
  const { tr } = useI18n();
  const router = useRouter();
  const dateFormatter = useInject(DateTimeProvider);
  const { releases, epics, users, liveEnabled } = input;

  const renderAvatar = (userId?: string) => {
    const user = userId ? users.find((u) => u.id === userId) : undefined;
    return <UserAvatar public user={user} className="size-6" />;
  };

  return {
    status: {
      label: tr("board.table.status"),
      mobile: "badge",
      align: "center",
      cell: (quest: QuestResource) => {
        const status = quest.metadata.status;
        const colors: Record<QuestStatus, string> = {
          draft: "rounded-full border-2 border-dashed border-violet-500",
          todo: "rounded-full bg-blue-500",
          in_progress: "rounded-full bg-orange-500",
          on_hold: "justify-between",
          review: "rounded-full border-2 border-violet-500",
          // Landing (#Q5099, #Q5488): completed, its pull request still open,
          // a cyan ring rather than the blue to-do dot.
          landing: "rounded-full border-2 border-cyan-500",
          completed: "rounded-full bg-green-500",
          shelved: "rounded-full bg-muted-foreground/50",
        };
        const label = tr(questStatusChip(quest).labelKey);
        const heldReason = holdReasonText(quest.metadata.heldReason ?? "");
        return (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  role="img"
                  aria-label={label}
                  data-testid={`quest-status-dot-${quest.shortId}`}
                  className={`inline-flex size-2.5 align-middle ${colors[status]}`}
                >
                  {status === "on_hold" && (
                    <>
                      <span className="bg-danger h-full w-[3px] rounded-[1px]" />
                      <span className="bg-danger h-full w-[3px] rounded-[1px]" />
                    </>
                  )}
                </span>
              }
            />
            <TooltipContent className="flex flex-col items-start gap-0.5">
              <span>{label}</span>
              {heldReason && (
                <span
                  data-testid={`quest-held-reason-${quest.shortId}`}
                  className="line-clamp-4 [overflow-wrap:anywhere] whitespace-pre-line opacity-80"
                >
                  {heldReason}
                </span>
              )}
            </TooltipContent>
          </Tooltip>
        );
      },
    },
    assignedTo: {
      label: tr("board.table.assigned"),
      mobile: "meta",
      cell: (quest: QuestResource) => {
        if (!quest.acceptedBy) {
          return <span className="text-muted-foreground">-</span>;
        }
        const user = users.find((u) => u.id === quest.acceptedBy);
        return (
          <QuestAssignee
            quest={quest}
            memberName={String(displayName(user, quest.acceptedBy))}
            member={
              <ProjectUserChip
                user={user}
                fallback={renderAvatar(quest.acceptedBy)}
                detail={
                  quest.acceptedAt
                    ? `${tr("board.table.started")} ${dateFormatter.of(quest.acceptedAt).fromNow()}`
                    : undefined
                }
              />
            }
          />
        );
      },
    },
    title: {
      label: tr("board.table.title"),
      sortable: true,
      mobile: "title",
      className: "w-full max-w-0 min-w-48",
      cell: (quest: QuestResource) => (
        <div className="flex flex-col overflow-hidden whitespace-nowrap">
          <Link
            href={router.path("projectQuest", {
              params: {
                projectSlug: router.state.params.projectSlug,
                shortId: String(quest.shortId),
              },
            })}
            onClick={(e) => e.stopPropagation()}
            className={`truncate text-sm font-medium ${quest.completedAt ? "text-muted-foreground line-through" : ""}`}
            title={`${formatReference("quest", quest.shortId)} - ${quest.title}`}
          >
            {formatReference("quest", quest.shortId)}{" "}
            <span className="text-muted-foreground">-</span> {quest.title}
          </Link>
          {quest.description && (
            <span className="text-muted-foreground truncate text-xs">
              {descriptionSnippet(quest.description)}
            </span>
          )}
        </div>
      ),
    },
    tags: {
      label: tr("board.table.tags"),
      mobile: "hidden",
      className: "max-w-0 min-w-24",
      cell: (quest: QuestResource) =>
        quest.tags && quest.tags.length > 0 ? (
          <span
            className="text-muted-foreground block truncate text-xs"
            title={quest.tags.join(", ")}
          >
            {quest.tags.join(", ")}
          </span>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    releaseId: {
      label: tr("board.table.release"),
      mobile: "badge",
      defaultHidden: true,
      className: "w-28",
      cell: (quest: QuestResource) => {
        const release = releases?.find((r) => r.id === quest.releaseId);
        return release ? (
          <Badge variant="outline" className="font-mono">
            <Flag className="size-3" />
            {release.tag ?? release.title}
          </Badge>
        ) : (
          <span className="text-muted-foreground">-</span>
        );
      },
    },
    epicId: {
      label: tr("board.table.epic"),
      mobile: "badge",
      defaultHidden: true,
      className: "w-24",
      cell: (quest: QuestResource) => {
        const epic = epics?.find((e) => e.id === quest.epicId);
        if (!epic) {
          return <span className="text-muted-foreground">-</span>;
        }
        return (
          <Tooltip>
            <TooltipTrigger
              render={
                <Link
                  href={router.path("projectEpic", {
                    params: {
                      projectSlug: router.state.params.projectSlug,
                      epicNumber: String(epic.number),
                    },
                  })}
                  onClick={(e) => e.stopPropagation()}
                  className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs"
                />
              }
            >
              <Layers className="size-3.5" />
              {formatReference("epic", epic.number)}
            </TooltipTrigger>
            <TooltipContent>{epic.title}</TooltipContent>
          </Tooltip>
        );
      },
    },
    ...(liveEnabled
      ? {
          live: {
            label: tr("board.table.live"),
            mobile: "badge",
            cell: (quest: QuestResource) => {
              const copies = quest.metadata.live ?? [];
              if (copies.length === 0) {
                return <span className="text-muted-foreground">-</span>;
              }
              return (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        data-testid={`quest-live-${quest.shortId}`}
                        className="inline-flex items-center gap-1 text-xs text-green-600 dark:text-green-400"
                      />
                    }
                  >
                    <Rocket className="size-3.5" />
                    {copies.length}
                  </TooltipTrigger>
                  <TooltipContent className="flex flex-col gap-0.5">
                    {copies.map((copy) => (
                      <span key={`${copy.app}/${copy.env}`}>
                        {copy.dirty
                          ? tr("board.table.live.unverified", {
                              args: [`${copy.app}/${copy.env}`],
                            })
                          : `${copy.app}/${copy.env}`}
                      </span>
                    ))}
                  </TooltipContent>
                </Tooltip>
              );
            },
          },
        }
      : {}),
    linked: {
      label: tr("board.table.linked"),
      defaultHidden: true,
      cell: (quest: QuestResource) =>
        quest.dependsOn || quest.metadata.waitsForRelease ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="text-muted-foreground inline-flex items-center gap-1 text-xs" />
              }
            >
              <Link2 className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>
              {quest.metadata.waitsForRelease
                ? tr("quest.view.accept.waitsForRelease", {
                    args: [quest.metadata.waitsForRelease.predecessor],
                  })
                : tr("board.table.linked.tooltip")}
            </TooltipContent>
          </Tooltip>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    priority: {
      label: tr("board.table.priority"),
      sortable: true,
      mobile: "badge",
      cell: (quest: QuestResource) => {
        const Icon = QUEST_PRIORITY_ICONS[quest.priority];
        return (
          <Badge
            variant="tint"
            tone={QUEST_PRIORITY_TONE[quest.priority]}
            className="capitalize"
          >
            <Icon className="size-3" />
            {quest.priority}
          </Badge>
        );
      },
    },
    size: {
      label: tr("board.table.size"),
      sortable: true,
      defaultHidden: true,
      mobile: "badge",
      className: "w-20",
      cell: (quest: QuestResource) => {
        const label = formatQuestSize(quest.size);
        return label ? (
          <Badge variant="outline" className="font-mono text-[11px]">
            {label}
          </Badge>
        ) : null;
      },
    },
    area: {
      label: tr("board.table.area"),
      sortable: true,
      mobile: "hidden",
      cell: (quest: QuestResource) => (
        <span className="text-xs">{quest.area}</span>
      ),
    },
    createdAt: {
      label: tr("board.table.created"),
      sortable: true,
      mobile: "hidden",
      cell: (quest: QuestResource) => (
        <TimeAgo
          value={quest.createdAt}
          className="text-muted-foreground text-xs"
        />
      ),
    },
    updatedAt: {
      label: tr("board.table.updated"),
      sortable: true,
      mobile: "meta",
      cell: (quest: QuestResource) => (
        <TimeAgo
          value={quest.updatedAt}
          className="text-muted-foreground text-xs"
        />
      ),
    },
  };
};
