import {
  Badge,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@alepha/ui";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@alepha/ui/command";
import { type I18n, formatReference } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Plus } from "lucide-react";
import { useState } from "react";

import {
  QUEST_STATUS_ICON,
  QUEST_STATUS_LABEL_KEYS,
  QUEST_STATUS_TONE,
} from "../quest/questChips.ts";
import {
  type QuestRef,
  useQuestRefSearch,
} from "../quest/useQuestRefSearch.ts";

export interface EpicQuestPickerProps {
  projectId: number;
  /**
   * Quest ids already attached to this epic — excluded from the list.
   */
  attachedIds: Set<number>;
  /**
   * True while a membership write on the page runs (#E59 rule 10).
   */
  disabled: boolean;
  onAttach: (questId: number) => void;
}

/**
 * Searchable popover that attaches a project quest to the epic. Lists every
 * project quest, drafts named among the statuses so a draft, loose or filed
 * under a different draft epic, still shows up — attaching moves it here, mirroring
 * `EpicController.attachQuest`, which reassigns `epicId` unconditionally
 * rather than refusing an already-attached quest.
 *
 * Each row wears its quest's status chip, and the quests still open come
 * before the completed and shelved ones (#Q3307): a finished quest stays
 * attachable, `attachQuest` allows it on a draft or ready epic, but it is no
 * longer mistaken for work to do.
 */
const EpicQuestPicker = (props: EpicQuestPickerProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [open, setOpen] = useState(false);

  // Read when the popover opens, and quiet on failure (#E59, #Q2326). Two
  // reads, each the latest 100 (#Q4817: four columns per quest through
  // `listQuestRefs`, and searched by the server as the person types), so a
  // project's old completed quests cannot push the open ones out of the
  // page: one read ordered by `-updatedAt` over every status did exactly
  // that. `draft` beside `todo`: the list leaves drafts out unless they are
  // named (#E178). A held draft stays out, through `on_hold`.
  const search = useQuestRefSearch(props.projectId, {
    statuses: ["todo,draft,in_progress,on_hold", "landing,completed,shelved"],
    enabled: open,
  });
  const quests = search.items;

  const available = quests.filter((q) => !props.attachedIds.has(q.id));
  const labelOf = (q: QuestRef) =>
    `${formatReference("quest", q.shortId)} ${q.title}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outlined"
            size="sm"
            disabled={props.disabled}
          />
        }
      >
        <Plus className="size-4" />
        {tr("epic.quests.attach")}
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command<QuestRef>
          items={available}
          itemToStringValue={labelOf}
          value={search.query}
          onValueChange={search.setQuery}
        >
          <CommandInput placeholder={tr("epic.quests.attach.search")} />
          <CommandEmpty>{tr("common.noResults")}</CommandEmpty>
          <CommandList>
            {(q: QuestRef) => (
              <CommandItem
                key={q.id}
                value={q}
                onClick={() => {
                  props.onAttach(q.id);
                  setOpen(false);
                }}
              >
                <span className="text-muted-foreground shrink-0 font-mono text-xs">
                  {formatReference("quest", q.shortId)}
                </span>
                <span className="min-w-0 flex-1 truncate">{q.title}</span>
                <Badge
                  variant="tint"
                  tone={QUEST_STATUS_TONE[q.status]}
                  className="shrink-0"
                  data-testid={`epic-quest-picker-status-${q.shortId}`}
                >
                  {(() => {
                    const Icon = QUEST_STATUS_ICON[q.status];
                    return (
                      <Icon className="size-3 shrink-0" aria-hidden="true" />
                    );
                  })()}
                  {tr(QUEST_STATUS_LABEL_KEYS[q.status])}
                </Badge>
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};

export default EpicQuestPicker;
