import { Badge } from "@alepha/ui";
import {
  formatReference,
  InspectorSection,
  isPlainLeftClick,
  LoreViewer,
  type ReferencePanelProps,
  WikiLinkPreviewState,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { EpicController } from "../../../../../api/controllers/EpicController.ts";
import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { questStatusChip } from "../quest/questChips.ts";
import { epicStatusChip } from "./epicStatus.ts";

export type EpicReferencePanelProps = ReferencePanelProps;

/**
 * Read-only epic view docked inside the Chat or Agents inspector pane (#Q5583):
 * title and status rollup, description, and quest list on the page background
 * using `InspectorSection`.
 */
const EpicReferencePanel = (props: EpicReferencePanelProps) => {
  const { tr } = useI18n();
  const epicApi = useClient<EpicController>();
  const questApi = useClient<QuestController>();
  const { projectId, projectSlug, id } = props;
  const epicNumber = Number(id);

  const query = useQuery<EpicResource>(
    {
      key: ["epic", projectId, epicNumber],
      staleTime: [5, "minutes"],
      handler: () =>
        epicApi.getEpicByNumber({
          params: { projectId, number: epicNumber },
        }),
      onError: () => {},
    },
    [epicApi, projectId, epicNumber],
  );

  const epic = query.data;
  const questsQuery = useQuery<{ epicId: number; items: QuestResource[] }>(
    {
      key: ["quests", projectId, { epicId: epic?.id }],
      enabled: !!epic,
      staleTime: [5, "minutes"],
      handler: async () => {
        const [rest, shelved] = await Promise.all([
          questApi.getQuests({
            params: { projectId },
            query: { epic: epic!.id, size: 100 },
          }),
          questApi.getQuests({
            params: { projectId },
            query: { epic: epic!.id, status: "shelved", size: 100 },
          }),
        ]);
        return {
          epicId: epic!.id,
          items: [...rest.content, ...shelved.content],
        };
      },
      onError: () => {},
    },
    [questApi, projectId, epic?.id],
  );

  if (!epic) {
    return (
      <div className="px-[19px]">
        <WikiLinkPreviewState loading={query.loading} />
      </div>
    );
  }

  const chip = epicStatusChip(epic);
  const StatusIcon = chip.icon;
  const quests =
    questsQuery.data?.epicId === epic.id ? questsQuery.data.items : [];

  return (
    <div
      data-testid="epic-reference-panel"
      className="flex flex-col gap-3 text-[13px]"
    >
      <div className="flex flex-col gap-1.5 px-[19px]">
        <h3 className="text-foreground text-sm leading-snug font-semibold">
          {epic.title}
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={chip.tone} className="gap-1">
            <StatusIcon className="size-3" aria-hidden="true" />
            <span>{tr(chip.labelKey)}</span>
          </Badge>
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {epic.progress.completed}/{epic.progress.total}
          </span>
        </div>
      </div>

      <InspectorSection title={tr("reference.panel.description")} separator>
        {epic.description ? (
          <LoreViewer
            element={{
              kind: "epic",
              projectId,
              projectSlug,
              id: epic.id,
            }}
            content={epic.description}
            onReferenceClick={props.onOpenReference}
            className="text-[13px] leading-relaxed [&_p]:my-1.5 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
          />
        ) : (
          <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
            {tr("reference.panel.emptyDescription")}
          </p>
        )}
      </InspectorSection>

      <InspectorSection
        title={
          <span>
            {tr("reference.panel.quests")}{" "}
            <span className="text-muted-foreground font-normal tabular-nums">
              {epic.progress.total}
            </span>
          </span>
        }
        separator
      >
        {quests.length === 0 ? (
          <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
            {tr("reference.panel.noQuests")}
          </p>
        ) : (
          <ul data-testid="epic-reference-quests" className="flex flex-col">
            {quests.map((quest) => {
              const questChip = questStatusChip(quest);
              const QuestIcon = questChip.icon;
              const href = `/${projectSlug}/quests/${quest.shortId}`;
              return (
                <li key={quest.id}>
                  <a
                    href={href}
                    onClick={(event) => {
                      if (
                        props.onOpenReference &&
                        isPlainLeftClick(event) &&
                        props.onOpenReference(href)
                      ) {
                        event.preventDefault();
                      }
                    }}
                    className="hover:bg-hover-weak -mx-1.5 flex min-h-[30px] items-center gap-2 rounded-md px-1.5 text-[13px] transition-colors"
                  >
                    <QuestIcon
                      className="text-muted-foreground size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-muted-foreground shrink-0 font-mono text-xs">
                      {formatReference("quest", quest.shortId)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {quest.title}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </InspectorSection>
    </div>
  );
};

export default EpicReferencePanel;
