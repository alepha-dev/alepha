import type { TraceLoreCard, TraceLoreChange } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import type { LoreCardContext } from "./LoreCardContext.ts";
import LoreCardFrame from "./LoreCardFrame.tsx";
import LoreChangeRow from "./LoreChangeRow.tsx";
import LoreInkLine from "./LoreInkLine.tsx";
import LoreRef from "./LoreRef.tsx";

export interface LoreUpdateCardProps {
  card: TraceLoreCard;
  pending: boolean;
  context: LoreCardContext;
}

/**
 * A quest or an epic a bot updates (#Q6591): only what changes, the old
 * value struck and the new one after it.
 */
const LoreUpdateCard = (props: LoreUpdateCardProps) => {
  const { tr } = useI18n();
  const { card, context, pending } = props;
  const foreign =
    card.project !== undefined && card.project !== context.projectId;
  const live =
    card.entity === "quest" && !foreign
      ? context.questOf(card.number)
      : undefined;
  const writing = pending && card.writing !== undefined;
  const changes = card.changes ?? [];
  // While it is written, the call says the new value only: the old one is
  // what the quest still holds.
  const before = (change: TraceLoreChange): TraceLoreChange => {
    if (!pending || change.from !== undefined || !live) return change;
    const from =
      change.field === "title"
        ? live.title
        : change.field === "priority"
          ? live.priority
          : change.field === "area"
            ? live.area
            : change.field === "size" && live.size !== undefined
              ? String(live.size)
              : undefined;
    return from !== undefined && from !== change.to
      ? { ...change, from }
      : change;
  };
  const renamed = changes.some((it) => it.field === "title");
  const title = foreign
    ? card.title
    : (live?.title ??
      (pending && renamed ? undefined : card.title) ??
      context.titleOf(card.entity, card.number));

  return (
    <LoreCardFrame
      testId="lore-update-card"
      writing={writing}
      pending={pending}
      className="px-3.5 py-2.5"
    >
      <div className="flex min-h-5 items-center gap-2">
        <LoreRef
          entity={card.entity}
          number={card.number}
          projectId={context.projectId}
          projectSlug={context.projectSlug}
          foreign={foreign}
        />
        <span
          data-testid="job-lore-title"
          className="min-w-0 flex-1 truncate font-medium"
        >
          {title}
        </span>
        <span className="text-muted-foreground shrink-0 text-xs">
          {pending
            ? tr("assistant.card.lore.updating")
            : tr("assistant.card.lore.updated")}
        </span>
      </div>
      {writing && changes.length === 0 && (
        <div className="mt-2">
          <LoreInkLine />
        </div>
      )}
      {changes.length > 0 && (
        <dl className="mt-2 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-y-1 text-[13px] leading-5">
          {changes.map((change, index) => (
            <LoreChangeRow
              key={`${change.field}-${index}`}
              change={before(change)}
              // The pen is on the field that came last.
              writing={writing && index === changes.length - 1}
              tail={card.writing?.tail}
            />
          ))}
        </dl>
      )}
    </LoreCardFrame>
  );
};

export default LoreUpdateCard;
