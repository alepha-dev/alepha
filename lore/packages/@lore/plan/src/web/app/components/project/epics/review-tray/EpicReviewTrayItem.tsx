import { Badge, Button, cn, Textarea } from "@alepha/ui";
import { currentProjectAtom, LoreViewer } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import type { EpicReviewItemResource } from "../../../../../../api/schemas/epicReviewItemResourceSchema.ts";
import {
  EpicReviewTrayAnswers,
  type EpicReviewTrayDraft,
} from "./EpicReviewTrayAnswers.ts";

export interface EpicReviewTrayItemProps {
  epicId: number;
  item: EpicReviewItemResource;
  draft: EpicReviewTrayDraft;
  onChange: (draft: EpicReviewTrayDraft) => void;
  /**
   * The tray's answers are being recorded: every control waits.
   */
  disabled?: boolean;
}

/**
 * One open blocker or question in the review tray (#Q5880): its number and
 * question, its context folded, its suggestions with their cost to pick
 * from (the recommended one picked to start with, a second click unpicks
 * it), the member's own words, and Waive on a question.
 */
const EpicReviewTrayItem = (props: EpicReviewTrayItemProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const [contextOpen, setContextOpen] = useState(false);
  const { item, draft } = props;
  const blocker = item.kind === "blocker";

  return (
    <div
      data-testid={`epic-review-tray-item-${item.number}`}
      data-kind={item.kind}
      className="space-y-2 px-3 py-2.5"
    >
      <div className="flex items-start gap-2">
        {/* Its number in the review, which is not its step's (#Q6831). */}
        <Badge variant="secondary" className="tabular-nums">
          {tr("epic.review.tray.item", { args: [String(item.number)] })}
        </Badge>
        {blocker && (
          <Badge variant="destructive">{tr("epic.review.blocker")}</Badge>
        )}
        <p
          className={cn(
            "min-w-0 text-sm font-medium [overflow-wrap:anywhere]",
            blocker && "text-danger-text",
          )}
        >
          {item.title}
        </p>
      </div>
      {item.context && (
        <div className="text-xs">
          <button
            type="button"
            aria-expanded={contextOpen}
            onClick={() => setContextOpen(!contextOpen)}
            className="text-muted-foreground hover:text-foreground flex items-center gap-1"
          >
            {contextOpen ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            {tr("epic.review.discuss.context")}
          </button>
          {contextOpen && (
            <div
              data-testid={`epic-review-tray-context-${item.number}`}
              className="text-muted-foreground mt-1 min-w-0 [overflow-wrap:anywhere]"
            >
              <LoreViewer
                element={{
                  kind: "epic",
                  projectId: project?.id ?? 0,
                  projectSlug: project?.slug ?? "",
                  id: props.epicId,
                }}
                content={item.context}
              />
            </div>
          )}
        </div>
      )}
      {item.suggestions.length > 0 && (
        <div className="flex flex-col gap-1">
          {item.suggestions.map((suggestion, index) => {
            const picked = draft.suggestion === index && !draft.waive;
            return (
              <button
                // A suggestion has no id but its place.
                key={index}
                type="button"
                aria-pressed={picked}
                disabled={props.disabled}
                data-testid={`epic-review-tray-suggestion-${item.number}-${index}`}
                onClick={() =>
                  props.onChange({
                    ...draft,
                    waive: false,
                    ...(picked
                      ? { suggestion: undefined }
                      : { suggestion: index }),
                  })
                }
                className={cn(
                  "flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm [overflow-wrap:anywhere] disabled:opacity-60",
                  picked
                    ? "border-primary bg-hover font-medium"
                    : "hover:bg-hover-weak",
                )}
              >
                <span className="text-muted-foreground font-mono">
                  {EpicReviewTrayAnswers.letter(index)}
                </span>
                <span className="min-w-0 flex-1">
                  {suggestion.label}
                  {suggestion.cost && (
                    <span className="text-muted-foreground font-normal">
                      {" "}
                      ({suggestion.cost})
                    </span>
                  )}
                </span>
                {item.recommended === index && (
                  <Badge variant="outline">
                    {tr("epic.review.recommended")}
                  </Badge>
                )}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex items-start gap-2">
        <Textarea
          data-testid={`epic-review-tray-text-${item.number}`}
          aria-label={tr("epic.review.answer.label")}
          placeholder={tr("epic.review.tray.text")}
          value={draft.text}
          disabled={props.disabled || draft.waive}
          rows={1}
          onChange={(event) =>
            props.onChange({ ...draft, text: event.target.value })
          }
          className="min-h-8 flex-1 text-sm"
        />
        {item.kind === "question" && (
          <Button
            size="sm"
            variant={draft.waive ? "solid" : "minimal"}
            aria-pressed={draft.waive}
            disabled={props.disabled}
            data-testid={`epic-review-tray-waive-${item.number}`}
            onClick={() => props.onChange({ ...draft, waive: !draft.waive })}
          >
            {tr("epic.review.waive")}
          </Button>
        )}
      </div>
    </div>
  );
};

export default EpicReviewTrayItem;
