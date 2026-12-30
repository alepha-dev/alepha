import { Badge, cn } from "@alepha/ui";
import type { TraceLoreCard } from "@lore/core/schemas";
import { formatQuestSize } from "@lore/plan/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import type { LoreCardContext } from "./LoreCardContext.ts";
import LoreCardFrame from "./LoreCardFrame.tsx";
import LoreCardTitle from "./LoreCardTitle.tsx";
import LorePriority from "./LorePriority.tsx";
import LoreQuestActions from "./LoreQuestActions.tsx";
import LoreQuestHolder from "./LoreQuestHolder.tsx";
import LoreQuestObjectives from "./LoreQuestObjectives.tsx";
import LoreRef from "./LoreRef.tsx";
import LoreStatusBadge from "./LoreStatusBadge.tsx";
import { LoreWriting } from "./LoreWriting.ts";
import LoreWritingBox from "./LoreWritingBox.tsx";
import { useJustEnded } from "./useJustEnded.ts";
import { useTypedLength } from "./useTypedLength.ts";

export interface LoreQuestCardProps {
  card: TraceLoreCard;
  /**
   * Its call has not answered yet: no quest exists.
   */
  pending: boolean;
  context: LoreCardContext;
}

/**
 * A quest a bot files (#Q6591): written on the card as the agent writes it,
 * then the quest itself, which the card follows: its status, who holds it,
 * its objectives, and what the reader may do of it next.
 */
const LoreQuestCard = (props: LoreQuestCardProps) => {
  const { tr } = useI18n();
  const { card, context, pending } = props;
  const [open, setOpen] = useState(false);
  const foreign =
    card.project !== undefined && card.project !== context.projectId;
  const live = pending || foreign ? undefined : context.questOf(card.number);
  const writing = pending && card.writing !== undefined;
  const typed = useTypedLength(LoreWriting.total(card), writing);
  const written = writing ? LoreWriting.cut(card, typed) : undefined;
  const filed = useJustEnded(pending, 700);
  const pop = filed && "lore-pop";

  const status = live?.status ?? card.status;
  const over =
    status === "completed" || status === "landing" || status === "shelved";
  const title = written
    ? written.title
    : (live?.title ?? card.title ?? context.titleOf("quest", card.number));
  const total = live?.objectives?.total ?? card.objectives?.length ?? 0;
  const done = live?.objectives?.completed ?? 0;
  const priority = live?.priority ?? card.priority;
  const size = formatQuestSize(live?.size ?? card.size);
  const needsAnswer =
    !over && status !== "in_progress" && card.tags?.includes("needs-answer");
  const tags = card.tags?.filter((tag) => tag !== "needs-answer") ?? [];

  return (
    <LoreCardFrame
      testId="lore-quest-card"
      writing={writing}
      pending={pending}
      className="px-3.5 py-2.5"
    >
      <div className="flex h-5 items-center gap-2 text-xs">
        {pending ? (
          <span className="text-muted-foreground font-medium">
            {tr("assistant.card.lore.newQuest")}
          </span>
        ) : (
          <>
            <span className={cn("shrink-0", pop)}>
              <LoreRef
                entity="quest"
                number={card.number}
                projectId={context.projectId}
                projectSlug={context.projectSlug}
                foreign={foreign}
              />
            </span>
            <span
              data-testid="lore-quest-area"
              className={cn("text-muted-foreground min-w-0 truncate", pop)}
            >
              {live?.area ?? card.area}
            </span>
            <span className="flex-1" />
            {live && <LoreQuestHolder quest={live} />}
            {needsAnswer && (
              <Badge
                variant="tint"
                tone="warning"
                data-testid="lore-needs-answer"
              >
                {tr("assistant.card.lore.needsAnswer")}
              </Badge>
            )}
            {status && <LoreStatusBadge status={status} className={cn(pop)} />}
          </>
        )}
      </div>
      <LoreCardTitle
        title={title}
        ink={pending}
        caret={written?.at === "title"}
        muted={over}
      />
      {written ? (
        <LoreWritingBox written={written} />
      ) : (
        <>
          {!over && card.excerpt && (
            <p
              data-testid="lore-excerpt"
              className={cn(
                "text-muted-foreground mt-1 line-clamp-2 text-[13px] leading-5 break-words",
                pop,
              )}
            >
              {card.excerpt}
            </p>
          )}
          <div
            className={cn(
              "text-muted-foreground flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs",
              over ? "mt-1" : "mt-2",
            )}
          >
            {!over && priority && <LorePriority priority={priority} />}
            {!over && size && (
              <span title={tr("board.table.size")} data-testid="lore-size">
                {size}
              </span>
            )}
            {total > 0 && (
              <button
                type="button"
                aria-expanded={open}
                disabled={pending}
                data-testid="lore-objectives-toggle"
                onClick={() => setOpen(!open)}
                className="hover:text-foreground flex h-6 cursor-pointer items-center gap-1 tabular-nums"
              >
                {done > 0
                  ? tr("assistant.card.lore.objectives.progress", {
                      args: [String(done), String(total)],
                    })
                  : total === 1
                    ? tr("assistant.card.lore.objectives.one")
                    : tr("assistant.card.lore.objectives.many", {
                        args: [String(total)],
                      })}
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    "size-3 transition-transform",
                    open && "rotate-90",
                  )}
                />
              </button>
            )}
            {!over && tags.length > 0 && (
              <span className="flex min-w-0 gap-2 max-sm:hidden">
                {tags.slice(0, 3).map((tag) => (
                  <span key={tag} data-testid="job-lore-tag">
                    {tag}
                  </span>
                ))}
              </span>
            )}
            <span className="flex-1" />
            {live && (
              <LoreQuestActions
                quest={live}
                projectId={context.projectId}
                onChanged={context.refresh}
              />
            )}
          </div>
        </>
      )}
      {open && !pending && (
        <LoreQuestObjectives
          card={card}
          quest={live}
          projectId={context.projectId}
        />
      )}
    </LoreCardFrame>
  );
};

export default LoreQuestCard;
