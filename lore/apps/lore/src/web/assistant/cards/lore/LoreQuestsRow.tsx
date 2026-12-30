import { cn } from "@alepha/ui";
import type { TraceLoreCard } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import type { LoreCardContext } from "./LoreCardContext.ts";
import LoreInkLine from "./LoreInkLine.tsx";
import LorePenCaret from "./LorePenCaret.tsx";
import LorePriority from "./LorePriority.tsx";
import LoreRef from "./LoreRef.tsx";
import LoreStatusBadge from "./LoreStatusBadge.tsx";
import { useTypedLength } from "./useTypedLength.ts";

export interface LoreQuestsRowQuest {
  id: string;
  card: TraceLoreCard;
  state: "running" | "done" | "failed";
}

export interface LoreQuestsRowProps {
  quest: LoreQuestsRowQuest;
  writing: boolean;
  context: LoreCardContext;
}

/**
 * One quest of several filed in a row: its line of their card.
 */
const LoreQuestsRow = (props: LoreQuestsRowProps) => {
  const { tr } = useI18n();
  const { context, writing } = props;
  const { card, state } = props.quest;
  const foreign =
    card.project !== undefined && card.project !== context.projectId;
  const live =
    state === "done" && !foreign ? context.questOf(card.number) : undefined;
  const written = card.title ?? "";
  const typed = useTypedLength(written.length, writing);
  const title = writing
    ? written.slice(0, typed)
    : (live?.title ?? card.title ?? context.titleOf("quest", card.number));
  const priority = live?.priority ?? card.priority;
  const status = live?.status ?? card.status;
  const area = live?.area ?? card.area;
  return (
    <li
      data-testid="lore-quests-row"
      className="hover:bg-hover-weak flex h-8 items-center gap-2 px-3.5 text-[13px]"
    >
      {state === "done" && priority ? (
        <LorePriority priority={priority} bare />
      ) : (
        <span className="size-3.5 shrink-0" />
      )}
      <span className="flex min-w-0 flex-1 items-center">
        {title ? (
          <span
            className={cn(
              "truncate",
              state === "failed" && "text-muted-foreground",
            )}
          >
            {title}
          </span>
        ) : state === "running" ? (
          <LoreInkLine />
        ) : null}
        {writing && title && <LorePenCaret />}
      </span>
      {state === "failed" && (
        <span
          title={card.error}
          className="text-danger-text shrink-0 text-xs font-medium"
        >
          {tr("assistant.card.lore.refused.quest_create")}
        </span>
      )}
      {state === "done" && (
        <>
          {area && (
            <span className="text-muted-foreground shrink-0 text-xs max-sm:hidden">
              {area}
            </span>
          )}
          {status && <LoreStatusBadge status={status} bare />}
          <LoreRef
            entity="quest"
            number={card.number}
            projectId={context.projectId}
            projectSlug={context.projectSlug}
            foreign={foreign}
          />
        </>
      )}
    </li>
  );
};

export default LoreQuestsRow;
