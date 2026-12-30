import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ArrowRight, MessageSquare, Square, SquareCheck } from "lucide-react";

import type { JobLoreItem } from "./JobLoreItems.ts";
import type { LoreCardContext } from "./lore/LoreCardContext.ts";
import LoreRef from "./lore/LoreRef.tsx";
import LoreStatusBadge from "./lore/LoreStatusBadge.tsx";

export interface JobLoreCardProps {
  item: Extract<JobLoreItem, { kind: "status" | "objective" | "comment" }>;
  context: LoreCardContext;
}

/**
 * A small Lore write, drawn as the item it changed (#E245, #Q5769): a
 * quest's status change, an objective ticked, a comment. Each `#Q` reference
 * is a link with the hover card other references have.
 *
 * Every kind is one row in a light frame, closer to the step lines around
 * it than to a boxed card (#Q5798): a status change reads `#Q12 · title ·
 * from → to · objectives`, the title the part that truncates, its verb
 * kept for screen readers while the chips say it.
 */
const JobLoreCard = (props: JobLoreCardProps) => {
  const { tr } = useI18n();
  const { item, context } = props;
  const card = item.card;
  const foreign =
    card.project !== undefined && card.project !== context.projectId;
  const title =
    card.title ??
    (foreign ? undefined : context.titleOf(card.entity, card.number));
  const link = (
    <LoreRef
      entity={card.entity}
      number={card.number}
      projectId={context.projectId}
      projectSlug={context.projectSlug}
      foreign={foreign}
    />
  );

  return (
    <div
      data-testid="job-lore-card"
      data-kind={item.kind}
      className="border-border bg-card flex min-w-0 items-center gap-2 rounded-lg border px-3.5 py-1.5 text-[13px]"
    >
      {item.kind === "comment" && (
        <>
          <MessageSquare
            aria-hidden="true"
            className="text-muted-foreground size-3.5 shrink-0"
          />
          {link}
          <span
            data-testid="job-lore-comment"
            className="text-muted-foreground min-w-0 truncate"
          >
            {card.excerpt}
          </span>
        </>
      )}
      {item.kind === "objective" && (
        <>
          {card.objective?.completed ? (
            <SquareCheck
              aria-hidden="true"
              className="text-success-text size-3.5 shrink-0"
            />
          ) : (
            <Square
              aria-hidden="true"
              className="text-muted-foreground size-3.5 shrink-0"
            />
          )}
          {link}
          <span
            data-testid="job-lore-objective"
            className={cn(
              "min-w-0 truncate",
              card.objective?.completed
                ? "text-muted-foreground line-through"
                : "text-foreground",
            )}
          >
            {card.objective?.title ??
              tr("assistant.card.lore.objective", {
                args: [String((card.objective?.id ?? 0) + 1)],
              })}
          </span>
        </>
      )}
      {item.kind === "status" && (
        <>
          {link}
          <span
            data-testid="job-lore-title"
            className="text-foreground min-w-0 flex-1 truncate"
          >
            {title}
          </span>
          <span
            data-testid="job-lore-verb"
            className={
              card.status ? "sr-only" : "text-muted-foreground shrink-0"
            }
          >
            {card.tool === "quest_complete"
              ? tr("assistant.card.lore.completed")
              : card.tool === "quest_accept"
                ? tr("assistant.card.lore.accepted")
                : card.tool === "quest_hold"
                  ? tr("assistant.card.lore.held")
                  : card.tool === "quest_shelve"
                    ? tr("assistant.card.lore.shelved")
                    : tr("assistant.card.lore.readied")}
          </span>
          {card.status && (
            <span className="ms-auto flex shrink-0 items-center gap-1.5">
              {item.objectives && (
                <span
                  data-testid="job-lore-objectives"
                  className="text-muted-foreground me-1 text-xs max-sm:hidden"
                >
                  {tr("assistant.card.plan.objectives", {
                    args: [
                      String(item.objectives.done),
                      String(item.objectives.total),
                    ],
                  })}
                </span>
              )}
              {item.from && (
                <>
                  <LoreStatusBadge
                    status={item.from}
                    testId="job-lore-from"
                    className="max-sm:hidden"
                  />
                  <ArrowRight
                    aria-hidden="true"
                    className="text-muted-foreground size-3 max-sm:hidden"
                  />
                </>
              )}
              <LoreStatusBadge status={card.status} testId="job-lore-to" />
            </span>
          )}
        </>
      )}
    </div>
  );
};

export default JobLoreCard;
