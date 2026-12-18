import { Badge, cn, TimeAgo } from "@alepha/ui";
import {
  displayName,
  expandCommentReferences,
  InspectorSection,
  LoreViewer,
  type ReferencePanelProps,
  useProjectUsers,
  WikiLinkPreviewState,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Circle, CircleCheck, CircleSlash } from "lucide-react";

import type { QuestCommentController } from "../../../../../api/controllers/QuestCommentController.ts";
import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestCommentResource } from "../../../../../api/schemas/questCommentResourceSchema.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { questStatusChip } from "./questChips.ts";

export type QuestReferencePanelProps = ReferencePanelProps;

/**
 * Read-only quest view docked inside the Chat or Agents inspector pane
 * (#Q5583): title and status, description, objectives checklist, and
 * discussion comments on the page background using `InspectorSection`.
 */
const QuestReferencePanel = (props: QuestReferencePanelProps) => {
  const { tr } = useI18n();
  const questApi = useClient<QuestController>();
  const commentApi = useClient<QuestCommentController>();
  const users = useProjectUsers();
  const { projectId, projectSlug, id } = props;

  const query = useQuery<QuestResource>(
    {
      key: ["wikilink-preview", projectId, `quest:${id}`],
      staleTime: [5, "minutes"],
      handler: async () =>
        (await questApi.getQuestByShortId({
          params: { projectId, shortId: Number(id) },
        })) as QuestResource,
      onError: () => {},
    },
    [questApi, projectId, id],
  );

  const quest = query.data;
  const commentsQuery = useQuery<{
    questId: number;
    rows: QuestCommentResource[];
  }>(
    {
      key: ["quest-comments", quest?.id, quest?.updatedAt],
      enabled: !!quest,
      handler: async () => ({
        questId: quest!.id,
        rows: await commentApi.listQuestComments({
          params: { id: quest!.id },
          query: {},
        }),
      }),
      onError: () => {},
    },
    [commentApi, quest?.id, quest?.updatedAt],
  );

  if (!quest) {
    return (
      <div className="px-[19px]">
        <WikiLinkPreviewState loading={query.loading} />
      </div>
    );
  }

  const chip = questStatusChip(quest);
  const StatusIcon = chip.icon;
  const userById = new Map(users.map((user) => [user.id, user]));
  const comments =
    commentsQuery.data?.questId === quest.id ? commentsQuery.data.rows : [];
  const objectives = quest.objectives ?? [];
  const progress = quest.metadata.objectivesProgress;
  const facts = [
    quest.priority ? tr(`dashboard.filterValue.${quest.priority}`) : undefined,
    quest.area,
  ].filter(Boolean);

  return (
    <div
      data-testid="quest-reference-panel"
      className="flex flex-col gap-3 text-[13px]"
    >
      <div className="flex flex-col gap-1.5 px-[19px]">
        <h3 className="text-foreground text-sm leading-snug font-semibold">
          {quest.title}
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={chip.tone} className="gap-1">
            <StatusIcon className="size-3" aria-hidden="true" />
            <span>{tr(chip.labelKey)}</span>
          </Badge>
          {facts.length > 0 && (
            <span className="text-muted-foreground text-xs">
              {facts.join(" · ")}
            </span>
          )}
        </div>
      </div>

      <InspectorSection title={tr("reference.panel.description")} separator>
        {quest.description ? (
          <LoreViewer
            element={{
              kind: "quest",
              projectId,
              projectSlug,
              id: quest.id,
            }}
            content={quest.description}
            onReferenceClick={props.onOpenReference}
            className="text-[13px] leading-relaxed [&_p]:my-1.5 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
          />
        ) : (
          <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
            {tr("reference.panel.emptyDescription")}
          </p>
        )}
      </InspectorSection>

      {objectives.length > 0 && (
        <InspectorSection
          title={
            <span>
              {tr("reference.panel.objectives")}{" "}
              <span className="text-muted-foreground font-normal tabular-nums">
                {progress.completed}/{progress.total}
              </span>
            </span>
          }
          separator
        >
          <ul
            data-testid="quest-reference-objectives"
            className="flex flex-col gap-1"
          >
            {objectives.map((objective) => {
              const waived = !objective.completed && !!objective.waivedReason;
              return (
                <li
                  key={objective.id}
                  className="flex min-h-[26px] items-start gap-2 py-0.5 text-[13px]"
                >
                  {objective.completed ? (
                    <CircleCheck
                      className="text-success-text mt-0.5 size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  ) : waived ? (
                    <CircleSlash
                      className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle
                      className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className={cn(
                      "min-w-0 flex-1",
                      (objective.completed || waived) &&
                        "text-muted-foreground line-through",
                    )}
                  >
                    {objective.title}
                    {waived && (
                      <span className="ms-1 text-xs no-underline">
                        ({tr("reference.panel.waived")})
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </InspectorSection>
      )}

      <InspectorSection title={tr("reference.panel.discussion")} separator>
        {comments.length === 0 ? (
          <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
            {tr("reference.panel.noDiscussion")}
          </p>
        ) : (
          <ul
            data-testid="quest-reference-discussion"
            className="flex flex-col gap-2.5"
          >
            {comments.map((comment) => {
              const author = comment.authorId
                ? displayName(userById.get(comment.authorId))
                : undefined;
              return (
                <li key={comment.id} className="flex flex-col gap-0.5">
                  <div className="flex items-baseline gap-1.5 text-xs">
                    {author && (
                      <span className="text-foreground font-medium">
                        {author}
                      </span>
                    )}
                    <TimeAgo
                      value={comment.createdAt}
                      className="text-muted-foreground text-[11px]"
                    />
                  </div>
                  <LoreViewer
                    element={{
                      kind: "quest",
                      projectId,
                      projectSlug,
                      id: quest.id,
                    }}
                    content={expandCommentReferences(comment.body, {
                      projectSlug,
                      members: [],
                    })}
                    onReferenceClick={props.onOpenReference}
                    className="text-[13px] leading-relaxed [&_p]:my-1 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
                  />
                </li>
              );
            })}
          </ul>
        )}
      </InspectorSection>
    </div>
  );
};

export default QuestReferencePanel;
