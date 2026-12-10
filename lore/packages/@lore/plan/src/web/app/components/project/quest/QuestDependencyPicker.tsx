import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  cn,
} from "@alepha/ui";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@alepha/ui/command";
import { type I18n, formatReference } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Check, ChevronDown, Link2, X } from "lucide-react";
import { useMemo, useState } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import { QUEST_STATUSES_WITH_DRAFTS } from "../../../../../api/schemas/questStatusesWithDrafts.ts";
import { type QuestRef, useQuestRefSearch } from "./useQuestRefSearch.ts";

export interface QuestDependencyPickerProps {
  projectId: number;
  /**
   * Selected predecessor quest id, or null when there is no dependency.
   */
  value: number | null;
  onChange: (value: number | null) => void;
  /**
   * When editing, the quest itself is excluded — a quest can't depend on itself.
   */
  excludeQuestId?: number;
}

/**
 * Searchable picker that sets a quest's predecessor (`dependsOn`). The
 * dependency engine (accept-time gating) and the `QuestView` questline display
 * already exist — this is the only surface that lets a user *set* the link from
 * the UI. Value is the predecessor's global quest id (or null).
 */
const QuestDependencyPicker = (props: QuestDependencyPickerProps) => {
  const { tr } = useI18n<I18n, "en">();
  const questApi = useClient<QuestController>();
  const [open, setOpen] = useState(false);
  // The quests the picker offers (#Q4817): four columns each, searched by
  // the server as the person types. The statuses name `draft`, so a draft,
  // loose or of a draft epic, is still offered as a predecessor: this is the
  // only surface that sets `dependsOn` from the UI, and it must work inside a
  // draft epic too (#E178).
  const search = useQuestRefSearch(props.projectId, {
    statuses: [QUEST_STATUSES_WITH_DRAFTS],
  });
  const quests = useMemo(
    () => search.items.filter((q) => q.id !== props.excludeQuestId),
    [search.items, props.excludeQuestId],
  );

  // The predecessor set, read by id when the page does not list it: an older
  // quest named "none" before (#Q4817).
  const listed = quests.find((q) => q.id === props.value);
  const named = useQuery(
    {
      key: ["quests", props.projectId, "refs", { id: props.value }],
      enabled: props.value != null && !listed,
      handler: async () =>
        (
          (await questApi.listQuestRefs({
            params: { projectId: props.projectId },
            query: { ids: String(props.value) },
          })) as QuestRef[]
        )[0],
      onError: () => {},
    },
    [questApi, props.projectId, props.value],
  ).data;
  const selected = listed ?? (named?.id === props.value ? named : undefined);
  const labelOf = (q: QuestRef) =>
    `${formatReference("quest", q.shortId)} - ${q.title}`;

  return (
    <div className="flex items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outlined"
              className={cn(
                "h-8 w-full min-w-0 justify-between rounded-lg font-normal",
                !selected && "text-muted-foreground",
              )}
            />
          }
        >
          {/* Leading glyph inside the trigger, the way a select trigger
              carries its icon beside the value. It used to sit next to the
              field's label in QuestCreate; every icon in that form lives
              inside its input, so it moved here. */}
          <Link2 className="text-muted-foreground mr-2 size-4 shrink-0" />
          <span className="truncate">
            {selected ? labelOf(selected) : tr("quest.create.dependsOn.none")}
          </span>
          <ChevronDown className="text-muted-foreground ml-auto size-4 shrink-0" />
        </PopoverTrigger>
        <PopoverContent
          // `--anchor-width` is what Base UI's positioner exposes for "as wide
          // as the trigger". The previous `--radix-popover-trigger-width` is
          // defined by nothing here, so the class collapsed to no width at all
          // and the popover sat at `PopoverContent`'s base `w-72` regardless of
          // how wide the trigger was.
          className="w-(--anchor-width) p-0"
          align="start"
        >
          <Command<QuestRef>
            items={quests}
            itemToStringValue={labelOf}
            value={search.query}
            onValueChange={search.setQuery}
          >
            <CommandInput placeholder={tr("quest.create.dependsOn.search")} />
            <CommandEmpty>{tr("quest.create.dependsOn.empty")}</CommandEmpty>
            <CommandList>
              {(q: QuestRef) => (
                <CommandItem
                  key={q.id}
                  value={q}
                  onClick={() => {
                    props.onChange(q.id === props.value ? null : q.id);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn(
                      "size-4 shrink-0",
                      q.id === props.value ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <span className="truncate">{labelOf(q)}</span>
                </CommandItem>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {props.value != null && (
        <Button
          type="button"
          variant="minimal"
          size="sm"
          onClick={() => props.onChange(null)}
          aria-label={tr("quest.create.dependsOn.clear")}
        >
          <X className="size-4" />
        </Button>
      )}
    </div>
  );
};

export default QuestDependencyPicker;
