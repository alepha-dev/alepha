import { TimeAgo } from "@alepha/ui";
import {
  currentProjectAtom,
  displayName,
  LoreViewer,
  ProjectAuthor,
  type ProjectUser,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { type I18nProvider, useI18n } from "alepha/react/i18n";
import {
  Archive,
  ArchiveRestore,
  BellRing,
  CheckSquare,
  Circle,
  CircleDashed,
  type LucideIcon,
  PauseCircle,
  Pencil,
  PlayCircle,
  Signature,
  SquareSlash,
  Sunrise,
  CircleCheck,
  UserMinus,
  UserPlus,
} from "lucide-react";

import type { QuestDiscussionEntry } from "./questDiscussionEntries.ts";
import { useFeedbackReference } from "./useFeedbackReference.ts";

export interface QuestDiscussionEventProps {
  entry: Extract<QuestDiscussionEntry, { kind: "event" }>;
  users: ProjectUser[];
}

/**
 * One system event in the Discussion, in the feed's two-column shape: a
 * round glyph in the gutter, then actor, a plain-text predicate and the
 * relative time right-aligned.
 *
 * The gutter carries the ICON, not the actor's avatar. A comment puts a face
 * there and an event puts the thing that happened, so the two are told apart
 * from the gutter alone, before any text is read. Showing both, as this did,
 * made every row start with a face and left the icon as decoration.
 *
 * The predicates go through `tr()`. The timeline this replaces hardcoded
 * English RPG titles ("Courageous Choice", "A New Dawn") that shipped
 * untranslated even in FR, and said "by **You**" for every actor regardless
 * of who acted.
 */
const QuestDiscussionEvent = (props: QuestDiscussionEventProps) => {
  const { entry } = props;
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  // Keyed on the feedback id, so this and the badge on the quest above it
  // pay for one read between them. Disabled for the events that carry no
  // feedback id, which is all of them but one.
  const { reference } = useFeedbackReference(entry.feedbackId);

  const user = entry.by
    ? props.users.find((u) => u.id === entry.by)
    : undefined;
  const actor = entry.by
    ? displayName(user, entry.by)
    : tr("quest.discussion.author.unknown");

  const Icon = ICONS[entry.action] ?? Pencil;

  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 gap-y-2 py-3">
      <span className="border-border text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-full border">
        <Icon className="size-3.5" />
      </span>
      {/* `min-h-7` matches the circle and `items-center` centres against
            it, so the actor line sits on the circle's midline rather than on
            its text baseline. A baseline sits the text high, which reads as
            misaligned the moment the glyph beside it is round. A phone has
            no room for the whole line, so it wraps there instead of being
            cut. */}
      <div className="flex min-h-7 items-start gap-2 text-sm md:items-center">
        <span className="min-w-0 max-md:py-1 max-md:wrap-anywhere md:truncate">
          <ProjectAuthor
            name={String(actor)}
            bot={entry.bot}
            className={
              entry.bot ? "font-medium hover:underline" : "font-medium"
            }
          />{" "}
          <span className="text-muted-foreground">
            {entry.action === "assigned_to"
              ? tr("quest.event.assignedTo", {
                  args: [
                    String(
                      displayName(
                        props.users.find((u) => u.id === entry.target),
                        entry.target ?? "",
                      ),
                    ),
                  ],
                })
              : predicate(tr, entry, reference)}
          </span>
        </span>
        <span className="text-muted-foreground ml-auto shrink-0 text-xs max-md:leading-7">
          {entry.bodyEdited && (
            <span className="mr-1 italic">{tr("quest.discussion.edited")}</span>
          )}
          <TimeAgo value={entry.at} />
        </span>
      </div>
      <div className="col-span-2 flex min-w-0 flex-col gap-2 empty:hidden md:col-span-1 md:col-start-2">
        {/* The changes past the first, which the header line already carries.
            One row per save rather than per field: they share an actor and an
            instant, so separate feed entries would repeat both. */}
        {(entry.changes?.length ?? 0) > 1 && (
          <ul className="flex flex-col gap-1">
            {entry.changes?.slice(1).map((change, index) => (
              <li
                key={`${change.field}-${index}`}
                className="text-muted-foreground flex gap-2 text-xs"
              >
                <Pencil className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0">{changeLine(tr, change)}</span>
              </li>
            ))}
          </ul>
        )}

        {/* Above the summary, because a reader deciding whether to trust a
            closed quest needs to know what was skipped before reading the
            account of what was done. */}
        {!!entry.waivers?.length && (
          <ul className="flex flex-col gap-1">
            {entry.waivers.map((waiver) => (
              <li
                key={waiver.title}
                className="text-muted-foreground flex gap-2 text-xs"
              >
                <SquareSlash className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0">
                  <span className="text-foreground font-medium">
                    {tr("quest.discussion.waived", { args: [waiver.title] })}
                  </span>{" "}
                  {waiver.reason}
                </span>
              </li>
            ))}
          </ul>
        )}

        {/* An event with a body reads as a comment, because that is what it
            is: the completion summary is what the person said as they closed
            the quest. Same bubble as a comment so the feed has one shape for
            "somebody wrote this". */}
        {entry.body && (
          <div className="border-border bg-muted/40 rounded-md border px-3 py-2.5 wrap-anywhere md:px-4 md:py-3">
            <LoreViewer
              // The box's padding alone sets its edges (#Q3660): the first and
              // last prose blocks carry their own `my-3`, which doubled it on top
              // and bottom.
              className="[&>:first-child]:mt-0 [&>:last-child]:mb-0"
              element={{
                kind: "quest",
                projectId: project?.id ?? 0,
                projectSlug: project?.slug ?? "",
                id: entry.questId ?? 0,
              }}
              content={entry.body}
            />
          </div>
        )}
      </div>
    </li>
  );
};

type Tr = I18nProvider["tr"];

/**
 * The plain-text half of the row. Two events say more than their action
 * name: a quest promoted from feedback names the item it came from, and a
 * completed objective names the objective.
 */
const predicate = (
  tr: Tr,
  entry: Extract<QuestDiscussionEntry, { kind: "event" }>,
  feedbackReference?: string,
): string => {
  if (entry.action === "created" && entry.feedbackId != null) {
    // `feedbackId` is the feedback row's DATABASE id, so the number a reader
    // knows has to be resolved (epic #32). Until it is - and if it never is,
    // because the item is gone or the reader's rank does not open the inbox -
    // the line says what it always said.
    //
    // The reference is plain text here while the badge above carries the
    // link, and that is a decision: making it clickable means splitting a
    // translated sentence around an anchor, and a fragment ending mid-phrase
    // is a worse trade than a number the reader can already click one line up.
    return String(
      feedbackReference
        ? tr("quest.event.createdFromFeedbackRef", {
            args: [feedbackReference],
          })
        : tr("quest.event.createdFromFeedback"),
    );
  }
  if (entry.action === "objective_completed" && entry.subject) {
    return tr("quest.event.objectiveCompleted", { args: [entry.subject] });
  }
  // An `updated` event says what it changed. The FIRST change becomes the
  // header line so the row reads as a sentence; the rest are listed under it
  // (see `changeLines`), because one save can move several fields and every
  // one of them carries the same actor and instant.
  if (entry.action === "updated" && entry.changes?.length) {
    return changeLine(tr, entry.changes[0]);
  }
  return tr(PREDICATE_KEYS[entry.action] ?? "quest.event.updated");
};

/**
 * One change, as the sentence that follows the actor's name.
 *
 * ⚠️ The fallback is the point, not an afterthought. `field` is a free-form
 * string written by whatever version of the server produced the row, so a
 * field this build has never heard of has to render as the honest generic
 * line rather than as a lie about a field it guessed at (feedback #2004).
 */
const changeLine = (
  tr: Tr,
  change: { field: string; from?: string; to?: string },
): string => {
  const { field, from, to } = change;

  switch (field) {
    case "priority":
      // The raw enum value, which is what every other surface shows: the
      // table's badge renders `quest.priority` with `capitalize` and there
      // are no per-value translations to reach for.
      return String(
        from && to
          ? tr("quest.event.change.priority", { args: [from, to] })
          : tr("quest.event.change.priorityTo", { args: [to ?? ""] }),
      );
    case "area":
      return tr("quest.event.change.area", { args: [to ?? ""] });
    case "title":
      return tr("quest.event.change.title", { args: [from ?? ""] });
    case "description":
      return tr("quest.event.change.description");
    case "objectives":
      return tr("quest.event.change.objectives");
    case "size":
      return tr("quest.event.change.size");
    case "dueAt":
      return String(
        to ? tr("quest.event.change.due") : tr("quest.event.change.dueCleared"),
      );
    case "tags":
      return String(
        to
          ? tr("quest.event.change.tagsAdded", { args: [to] })
          : tr("quest.event.change.tagsRemoved", { args: [from ?? ""] }),
      );
    case "attachments":
      return String(
        to
          ? tr("quest.event.change.attached", { args: [to] })
          : tr("quest.event.change.detached", { args: [from ?? ""] }),
      );
    case "epic":
      return String(
        to
          ? tr("quest.event.change.epic", { args: [to] })
          : tr("quest.event.change.epicCleared"),
      );
    case "release":
      return String(
        to
          ? tr("quest.event.change.release", { args: [to] })
          : tr("quest.event.change.releaseCleared"),
      );
    default:
      return tr("quest.event.updated");
  }
};

const ICONS: Record<string, LucideIcon> = {
  created: Sunrise,
  assigned: Signature,
  assigned_to: UserPlus,
  unassigned: UserMinus,
  stopped: PauseCircle,
  job_ended: UserMinus,
  completed: CircleCheck,
  objective_completed: CheckSquare,
  reminder_sent: BellRing,
  shelved: Archive,
  unshelved: ArchiveRestore,
  held: PauseCircle,
  unheld: PlayCircle,
  // The status chip's own glyphs (#E178): dashed while a draft, whole once
  // it is ready to be taken.
  drafted: CircleDashed,
  readied: Circle,
  updated: Pencil,
};

const PREDICATE_KEYS: Record<
  string,
  | "quest.event.created"
  | "quest.event.assigned"
  | "quest.event.unassigned"
  | "quest.event.stopped"
  | "quest.event.jobEnded"
  | "quest.event.completed"
  | "quest.event.objectiveCompletedBare"
  | "quest.event.reminderSent"
  | "quest.event.shelved"
  | "quest.event.unshelved"
  | "quest.event.held"
  | "quest.event.unheld"
  | "quest.event.drafted"
  | "quest.event.readied"
  | "quest.event.updated"
> = {
  created: "quest.event.created",
  assigned: "quest.event.assigned",
  unassigned: "quest.event.unassigned",
  // The start cleared, the assignee kept (#E196).
  stopped: "quest.event.stopped",
  // Handed back to To do when its agent job ended (#Q4350).
  job_ended: "quest.event.jobEnded",
  completed: "quest.event.completed",
  objective_completed: "quest.event.objectiveCompletedBare",
  reminder_sent: "quest.event.reminderSent",
  shelved: "quest.event.shelved",
  unshelved: "quest.event.unshelved",
  // The hold REASON is not here. It is a comment posted in the same
  // transaction, so it renders as the discussion entry immediately after
  // this event rather than as text on it.
  held: "quest.event.held",
  unheld: "quest.event.unheld",
  // Written by `QuestDraftService` (#E178) when a loose quest is marked
  // draft or ready.
  drafted: "quest.event.drafted",
  readied: "quest.event.readied",
  updated: "quest.event.updated",
};

export default QuestDiscussionEvent;
