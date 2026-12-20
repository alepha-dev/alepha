import { Button, cn } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import type { ChatAssistantController } from "@lore/chat/api";
import type { AgentRunPending } from "@lore/core/schemas";
import { useAction, useClient } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { CircleCheck, CircleHelp } from "lucide-react";
import { Fragment } from "react";

import { jobAskFormSchema } from "./jobAskFormSchema.ts";
import { JobCardFormat } from "./JobCardFormat.ts";
import { useElapsed } from "./useElapsed.ts";

export interface JobAskCardProps {
  projectId: number;
  roomId: string;
  pending: AgentRunPending & { messageId: string };
  /**
   * The viewer may steer the job: answer or skip. Others read the card.
   */
  canAnswer: boolean;
}

/**
 * A job's question to a member (#E245, #Q5764): a blue card at the step
 * that asked, its job paused since. Each question's options are a radio
 * group (the recommended one marked), with an "Other" field for an answer
 * of one's own; Skip or Answer and resume sends the answer to the job as
 * its next message. Once answered the card stays, read-only, with the
 * answer and who gave it.
 */
const JobAskCard = (props: JobAskCardProps) => {
  const { tr } = useI18n();
  const api = useClient<ChatAssistantController>();
  const pending = props.pending;
  const questions = pending.input.questions;
  const decided = Boolean(pending.decidedAt);
  const elapsed = useElapsed(pending.createdAt, !decided, 30);
  const form = useForm({
    schema: jobAskFormSchema,
    initialValues: {},
    handler: () => undefined,
  });
  const values = useFormValues(form) as Record<string, string | undefined>;
  const chosen = (index: number) => values[`choice${index}`];
  const answerOf = (index: number) =>
    values[`other${index}`]?.trim() || chosen(index);
  const complete = questions.every((_, index) => Boolean(answerOf(index)));

  const send = useAction<[skip: boolean], void>(
    {
      handler: async (_ctx, skip) => {
        await api.answerAssistantAsk({
          params: {
            projectId: props.projectId,
            roomId: props.roomId,
            messageId: pending.messageId,
          },
          body: skip
            ? { skip: true }
            : { answers: questions.map((_, index) => answerOf(index)!) },
        });
      },
    },
    [props.projectId, props.roomId, pending.messageId, values],
  );
  const busy = send.loading;
  const inline = (text: string) =>
    text.split(/(`[^`]+`)/g).map((part, index) =>
      part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
        <code
          // Fragments of one sentence have no id but their place.
          key={index}
          className="bg-muted-foreground/10 rounded px-1 font-mono text-[0.9em]"
        >
          {part.slice(1, -1)}
        </code>
      ) : (
        <Fragment key={index}>{part}</Fragment>
      ),
    );

  return (
    <div
      data-testid="job-ask-card"
      data-state={decided ? "answered" : "waiting"}
      className={cn(
        "bg-card overflow-hidden rounded-lg border text-xs",
        decided ? "border-border" : "border-primary/60",
      )}
    >
      {questions.map((question, index) => (
        <div
          key={question.question}
          data-testid="job-ask-question"
          className="border-border border-b px-3 py-2.5 last:border-b-0"
        >
          <div className="flex items-center gap-2">
            <span className="bg-primary/10 text-primary inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium">
              <CircleHelp aria-hidden="true" className="size-3" />
              {tr("assistant.card.ask.question")}
            </span>
            {index === 0 && !decided && (
              <span
                data-testid="job-ask-paused"
                className="text-muted-foreground text-[11px]"
              >
                {tr("assistant.card.ask.paused", {
                  args: [JobCardFormat.minutes(elapsed ?? 0)],
                })}
              </span>
            )}
            {questions.length > 1 && (
              <span
                data-testid="job-ask-index"
                className="text-muted-foreground ms-auto text-[11px]"
              >
                {tr("assistant.card.ask.index", {
                  args: [String(index + 1), String(questions.length)],
                })}
              </span>
            )}
          </div>
          <div className="text-foreground mt-1.5 text-sm font-medium">
            {inline(question.question)}
          </div>
          {decided ? (
            <div
              data-testid="job-ask-answer"
              className="text-foreground mt-1.5 flex items-center gap-1.5"
            >
              <CircleCheck
                aria-hidden="true"
                className="text-success-text size-3.5 shrink-0"
              />
              {pending.skipped
                ? tr("assistant.card.ask.skipped")
                : (pending.answers?.[index] ?? "")}
            </div>
          ) : (
            <>
              <div
                role="radiogroup"
                aria-label={question.question}
                className="mt-2 flex flex-col gap-1"
              >
                {question.options.map((option) => {
                  const selected =
                    chosen(index) === option.label &&
                    !values[`other${index}`]?.trim();
                  return (
                    <button
                      key={option.label}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-testid="job-ask-option"
                      disabled={!props.canAnswer || busy}
                      onClick={() => {
                        form.input[
                          `choice${index}` as keyof typeof form.input
                        ].set(option.label as never);
                        form.input[
                          `other${index}` as keyof typeof form.input
                        ].set(undefined as never);
                      }}
                      className={cn(
                        "flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left disabled:cursor-default",
                        selected
                          ? "border-primary bg-hover font-medium"
                          : "border-border hover:bg-hover-weak",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-0.5 size-3.5 shrink-0 rounded-full border-2",
                          selected
                            ? "border-primary bg-primary"
                            : "border-muted-foreground/50",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="text-foreground flex items-center gap-1.5">
                          {option.label}
                          {question.recommended === option.label && (
                            <span
                              data-testid="job-ask-recommended"
                              className="bg-success/15 text-success-text rounded px-1.5 text-[10px] font-medium"
                            >
                              {tr("assistant.card.ask.recommended")}
                            </span>
                          )}
                        </span>
                        {option.description && (
                          <span className="text-muted-foreground mt-0.5 block font-normal">
                            {inline(option.description)}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              {props.canAnswer && (
                <div className="mt-2">
                  <Control
                    input={
                      form.input[`other${index}` as keyof typeof form.input]
                    }
                    disabled={busy}
                    label=""
                    icon={null}
                    placeholder={tr("assistant.card.ask.other")}
                    inputProps={{
                      "aria-label": tr("assistant.card.ask.other"),
                      "data-testid": "job-ask-other",
                    }}
                  />
                </div>
              )}
            </>
          )}
        </div>
      ))}
      {decided ? (
        <div
          data-testid="job-ask-by"
          className="text-muted-foreground border-border border-t px-3 py-1.5 text-[11px]"
        >
          {pending.skipped
            ? tr("assistant.card.ask.skippedBy", {
                args: [pending.decidedByName ?? ""],
              })
            : tr("assistant.card.ask.answeredBy", {
                args: [pending.decidedByName ?? ""],
              })}
        </div>
      ) : props.canAnswer ? (
        <div className="border-border flex items-center justify-end gap-2 border-t px-3 py-2">
          <Button
            type="button"
            size="xs"
            variant="minimal"
            data-testid="job-ask-skip"
            disabled={busy}
            loading={busy}
            onClick={() => void send.run(true)}
          >
            {tr("assistant.card.ask.skip")}
          </Button>
          <Button
            type="button"
            size="xs"
            data-testid="job-ask-send"
            disabled={!complete || busy}
            loading={busy}
            onClick={() => void send.run(false)}
          >
            {tr("assistant.card.ask.send")}
          </Button>
        </div>
      ) : null}
    </div>
  );
};

export default JobAskCard;
