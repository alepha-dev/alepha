import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown } from "lucide-react";

import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { QUEST_STATUS_ICON, QUEST_STATUS_LABEL_KEYS } from "./questChips.ts";
import {
  type QuestStatusMoves,
  type QuestStatusVerb,
  questStatusMoves,
} from "./questStatusMoves.ts";

export interface QuestStatusPickerProps {
  quest: QuestResource;
  /**
   * The verbs this mount offers, each the page's own run (its confirmation,
   * its dialog and its lifecycle update). A verb left out is not listed:
   * the quest dialog withholds Start, Stop, Complete and Mark landed, as its
   * header does.
   */
  verbs: QuestStatusMoves;
  /**
   * Whether every verb is off right now: a write in flight.
   */
  busy?: boolean;
}

/**
 * The rail's Status row (#Q5187): the quest's status, and the statuses it
 * may move to from here, forward and back, each through the verb the server
 * already has.
 *
 * It is a second door, not a second implementation: every entry runs the
 * page's own verb (`QuestView`), so a confirm, the hold dialog and the
 * completion dialog are the ones the header and the action rows open. Which
 * moves are listed is `questStatusMoves`'s to say.
 *
 * A quest with nowhere to go reads as plain text with the reason as its
 * title: a completed quest is final (reopen was retired with #E48), and a
 * draft of an epic is the epic's to make ready.
 */
const QuestStatusPicker = (props: QuestStatusPickerProps) => {
  const { quest } = props;
  const { tr } = useI18n();
  const status = quest.metadata.status;
  const label = tr(QUEST_STATUS_LABEL_KEYS[status]);
  const Icon = QUEST_STATUS_ICON[status];
  const moves = questStatusMoves(quest, props.verbs);

  if (moves.length === 0) {
    const why =
      status === "completed"
        ? tr("quest.rail.status.final")
        : status === "draft" && quest.epicId != null
          ? tr("quest.rail.status.byEpic")
          : tr("quest.rail.status.none");
    return (
      <span
        data-testid="quest-status"
        title={why}
        className="inline-flex items-center gap-1.5"
      >
        <Icon className="text-muted-foreground size-4" />
        {label}
      </span>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={props.busy}
        data-testid="quest-status-picker"
        className="hover:bg-hover -mx-1 -my-0.5 inline-flex items-center gap-1.5 rounded px-1 py-0.5 align-top disabled:opacity-60"
      >
        <Icon className="text-muted-foreground size-4" />
        <span className="truncate">{label}</span>
        <ChevronDown className="text-muted-foreground size-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        {moves.map((move) => {
          const MoveIcon = QUEST_STATUS_ICON[move.to];
          return (
            <DropdownMenuItem
              key={move.verb}
              data-testid="quest-status-option"
              data-status={move.to}
              data-verb={move.verb}
              disabled={props.busy || move.disabled}
              title={move.title}
              onClick={() => props.verbs[move.verb]?.run()}
            >
              <MoveIcon className="text-muted-foreground size-4" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">
                  {tr(QUEST_STATUS_LABEL_KEYS[move.to])}
                </span>
                <span className="text-muted-foreground truncate text-xs">
                  {tr(VERB_LABEL_KEYS[move.verb])}
                </span>
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default QuestStatusPicker;

/**
 * What each entry says it does, under the status it leads to.
 */
const VERB_LABEL_KEYS: Record<
  QuestStatusVerb,
  | "quest.view.actions.markReady"
  | "quest.view.actions.markDraft"
  | "quest.view.actions.accept"
  | "quest.rail.status.stop"
  | "quest.review.request"
  | "quest.review.approve"
  | "quest.review.requestChanges"
  | "quest.view.actions.complete"
  | "landing.markLanded.action"
  | "quest.view.actions.hold"
  | "quest.view.actions.unhold"
  | "quest.view.actions.shelve"
  | "quest.view.actions.unshelve"
> = {
  ready: "quest.view.actions.markReady",
  draft: "quest.view.actions.markDraft",
  accept: "quest.view.actions.accept",
  stop: "quest.rail.status.stop",
  requestReview: "quest.review.request",
  approve: "quest.review.approve",
  requestChanges: "quest.review.requestChanges",
  complete: "quest.view.actions.complete",
  markLanded: "landing.markLanded.action",
  hold: "quest.view.actions.hold",
  unhold: "quest.view.actions.unhold",
  shelve: "quest.view.actions.shelve",
  unshelve: "quest.view.actions.unshelve",
};
