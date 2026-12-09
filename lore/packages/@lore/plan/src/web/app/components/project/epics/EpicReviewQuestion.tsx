import { Badge, Button, Card, CardContent, cn, useDialog } from "@alepha/ui";
import { currentProjectAtom, type I18n, LoreViewer } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Sparkles } from "lucide-react";

import type { EpicReviewAnswer } from "../../../../../api/schemas/epicReviewAnswerSchema.ts";
import type { EpicReviewItemResource } from "../../../../../api/schemas/epicReviewItemResourceSchema.ts";

export interface EpicReviewQuestionProps {
  epicId: number;
  item: EpicReviewItemResource;
  /**
   * Whether the reader may answer: `epic:write`, and the epic still `draft`
   * or `ready`.
   */
  writable: boolean;
  /**
   * The answer in flight for this item (#Q4510): its controls wait, and the
   * one clicked spins. Absent while no answer of it is in flight.
   */
  answering?: EpicReviewAnswer;
  /**
   * The answer in flight is one the assistant applies next (#Q4845): its
   * "and apply" control spins, not the plain one.
   */
  applying?: boolean;
  onAnswer: (number: number, answer: EpicReviewAnswer) => void;
  /**
   * Answer, then have the assistant bring the epic and its quests in line
   * (#Q4845). Given only where the assistant answers this reader: each
   * suggestion and the written answer then offer "and apply".
   */
  onApply?: (number: number, answer: EpicReviewAnswer) => void;
  /**
   * The assistant is busy with a turn: "and apply" waits for it to end.
   */
  applyBusy?: boolean;
}

/**
 * One open review question (#E121), answerable in place: its number as
 * stored, the question, its context, each suggestion with its cost and the
 * reviewer's pick marked. Pick a suggestion, write an answer, or waive;
 * with the assistant on, a pick or a written answer may also be applied
 * (#Q4845): recorded, then the assistant edits the plan to match.
 *
 * The write itself is the page's (`onAnswer`), which runs answers in
 * order. Only the question being answered shows it (#Q4510): its controls
 * wait and the one clicked spins; the other questions stay as they are.
 */
const EpicReviewQuestion = (props: EpicReviewQuestionProps) => {
  const { tr } = useI18n<I18n, "en">();
  const dialog = useDialog();
  const [project] = useStore(currentProjectAtom);
  const { item } = props;
  const pending = props.answering;
  const disabled = !!pending || !props.writable;

  const apply = props.writable ? props.onApply : undefined;
  const applyHint = tr("epic.review.apply.hint");

  const write = async (then = props.onAnswer) => {
    const answer = await dialog.prompt({
      title: tr("epic.review.answer.title", { args: [String(item.number)] }),
      description: item.title,
      label: tr("epic.review.answer.label"),
      confirmLabel: tr("epic.review.answer.submit"),
      cancelLabel: tr("common.cancel"),
      validate: (value) =>
        value.trim() ? null : tr("epic.review.answer.required"),
    });
    if (answer?.trim()) then(item.number, { answer: answer.trim() });
  };

  return (
    <Card
      data-testid={`epic-review-question-${item.number}`}
      data-kind={item.kind}
      // A blocker is drawn in red (#Q3634): it stops the plan.
      className={item.kind === "blocker" ? "ring-danger/60" : undefined}
    >
      <CardContent className="space-y-3">
        <div className="flex items-start gap-3">
          <Badge variant="secondary" className="font-mono tabular-nums">
            {item.number}
          </Badge>
          {item.kind === "blocker" && (
            <Badge
              variant="destructive"
              data-testid={`epic-review-blocker-${item.number}`}
            >
              {tr("epic.review.blocker")}
            </Badge>
          )}
          {/* A long token wraps rather than widen the card (#Q4577); a code
              block in the context scrolls inside it on its own. */}
          <p
            data-testid={`epic-review-title-${item.number}`}
            className={cn(
              "min-w-0 font-medium [overflow-wrap:anywhere]",
              item.kind === "blocker" && "text-danger-text",
            )}
          >
            {item.title}
          </p>
        </div>
        {item.context && (
          <div
            data-testid={`epic-review-context-${item.number}`}
            className="text-muted-foreground min-w-0 text-sm [overflow-wrap:anywhere]"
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
        {item.suggestions.length > 0 && (
          <ul className="space-y-2">
            {item.suggestions.map((suggestion, index) => (
              <li
                key={index}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2"
              >
                <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
                  <span className="text-muted-foreground mr-2 font-mono">
                    {String.fromCharCode(65 + index)}
                  </span>
                  {suggestion.label}
                  {suggestion.cost && (
                    <span className="text-muted-foreground">
                      {" "}
                      ({suggestion.cost})
                    </span>
                  )}
                  {item.recommended === index && (
                    <Badge variant="outline" className="ml-2">
                      {tr("epic.review.recommended")}
                    </Badge>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant={item.recommended === index ? "solid" : "outlined"}
                    intent={item.recommended === index ? "primary" : "none"}
                    disabled={disabled}
                    loading={!props.applying && pending?.suggestion === index}
                    onClick={() =>
                      props.onAnswer(item.number, { suggestion: index })
                    }
                  >
                    {tr("epic.review.pick")}
                  </Button>
                  {apply && (
                    <Button
                      size="sm"
                      variant="outlined"
                      title={applyHint}
                      data-testid={`epic-review-apply-${item.number}-${index}`}
                      disabled={disabled || props.applyBusy}
                      loading={props.applying && pending?.suggestion === index}
                      onClick={() => apply(item.number, { suggestion: index })}
                    >
                      <Sparkles />
                      {tr("epic.review.pickApply")}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {props.writable && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outlined"
              disabled={disabled}
              loading={!props.applying && pending?.answer !== undefined}
              onClick={() => void write()}
            >
              {tr("epic.review.write")}
            </Button>
            {apply && (
              <Button
                size="sm"
                variant="outlined"
                title={applyHint}
                data-testid={`epic-review-write-apply-${item.number}`}
                disabled={disabled || props.applyBusy}
                loading={props.applying && pending?.answer !== undefined}
                onClick={() => void write(apply)}
              >
                <Sparkles />
                {tr("epic.review.writeApply")}
              </Button>
            )}
            <Button
              size="sm"
              variant="minimal"
              disabled={disabled}
              loading={pending?.waive === true}
              onClick={() => props.onAnswer(item.number, { waive: true })}
            >
              {tr("epic.review.waive")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default EpicReviewQuestion;
