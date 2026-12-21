import { cn } from "@alepha/ui";
import { InlineTypedReferences } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ArrowRight, Square, SquareCheck } from "lucide-react";

import type { JobLoreItem } from "./JobLoreItems.ts";

export interface JobLoreCardProps {
  item: JobLoreItem;
  projectId: number;
  projectSlug: string;
  /**
   * The item's title, read from the project when the call's result did not
   * carry it.
   */
  title?: string;
}

/**
 * A Lore write a job made, drawn as the item it changed (#E245, #Q5769):
 * a quest's status change, a quest created, a folio edited or created, an
 * objective ticked. Each `#Q` / `#F` reference is a link with the hover
 * card other references have (`InlineTypedReferences`).
 *
 * Every kind is one row in a light frame, closer to the step lines around
 * it than to a boxed card (#Q5798): a status change reads `#Q12 · title ·
 * from → to · objectives`, the title the part that truncates, its verb
 * kept for screen readers while the pills say it.
 */
const JobLoreCard = (props: JobLoreCardProps) => {
  const { tr } = useI18n();
  const card = props.item.card;
  const letter =
    card.entity === "folio" ? "F" : card.entity === "epic" ? "E" : "Q";
  const ref =
    card.number !== undefined ? `#${letter}${card.number}` : undefined;
  const title = card.title ?? props.title;
  const link = ref ? (
    <InlineTypedReferences
      text={ref}
      projectId={props.projectId}
      projectSlug={props.projectSlug}
      linkTestId="job-lore-ref"
      linkClassName="font-mono"
    />
  ) : null;
  const pill = (status: string, testId: string) => (
    <span
      data-testid={testId}
      className={cn(
        "shrink-0 rounded border px-1.5 font-mono text-[10px] leading-4",
        status === "completed" || status === "landing"
          ? "border-success/40 text-success-text"
          : status === "in_progress"
            ? "border-primary/40 text-primary"
            : "border-border text-muted-foreground",
      )}
    >
      {status}
    </span>
  );
  const badge = (label: string, tone: "new" | "edited") => (
    <span
      data-testid="job-lore-badge"
      className={cn(
        "shrink-0 rounded px-1.5 text-[10px] font-medium",
        tone === "new"
          ? "bg-success/15 text-success-text"
          : "bg-primary/10 text-primary",
      )}
    >
      {label}
    </span>
  );

  return (
    <div
      data-testid="job-lore-card"
      data-kind={props.item.kind}
      className="border-border/60 flex min-w-0 items-center gap-2 rounded-md border px-2 py-1 text-xs"
    >
      {props.item.kind === "objective" ? (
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
          <span className="ms-auto shrink-0">{link}</span>
        </>
      ) : (
        <>
          {props.item.kind === "created" &&
            badge(tr("assistant.card.lore.new"), "new")}
          {props.item.kind === "folio" &&
            (card.created
              ? badge(tr("assistant.card.lore.new"), "new")
              : badge(tr("assistant.card.lore.edited"), "edited"))}
          <span className="shrink-0">{link}</span>
          {title && (
            <span
              data-testid="job-lore-title"
              className="text-foreground min-w-0 truncate"
            >
              {title}
            </span>
          )}
          {props.item.kind === "status" && (
            <span
              data-testid="job-lore-verb"
              className={
                card.status
                  ? "sr-only"
                  : "text-muted-foreground ms-auto shrink-0"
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
          )}
          {props.item.kind === "created" && card.tags?.length ? (
            <span className="ms-auto flex shrink-0 items-center gap-1">
              {card.tags.map((tag) => (
                <span
                  key={tag}
                  data-testid="job-lore-tag"
                  className={cn(
                    "rounded px-1.5 text-[10px]",
                    tag === "needs-answer"
                      ? "bg-warning/15 text-warning-text font-medium"
                      : "text-muted-foreground",
                  )}
                >
                  {tag}
                </span>
              ))}
            </span>
          ) : null}
          {props.item.kind === "status" && card.status && (
            <span className="ms-auto flex shrink-0 items-center gap-1.5">
              {props.item.from && (
                <>
                  {pill(props.item.from, "job-lore-from")}
                  <ArrowRight
                    aria-hidden="true"
                    className="text-muted-foreground size-3"
                  />
                </>
              )}
              {pill(card.status, "job-lore-to")}
              {props.item.objectives && (
                <span
                  data-testid="job-lore-objectives"
                  className="text-muted-foreground ms-1 text-[11px]"
                >
                  {tr("assistant.card.plan.objectives", {
                    args: [
                      String(props.item.objectives.done),
                      String(props.item.objectives.total),
                    ],
                  })}
                </span>
              )}
            </span>
          )}
        </>
      )}
    </div>
  );
};

export default JobLoreCard;
