import { useI18n } from "alepha/react/i18n";
import { CircleCheck, MessageCircleQuestion } from "lucide-react";

import type { CardAnswer } from "../../../../schemas/cards/cardAnswerSchema.ts";
import type { CardBlock } from "../../../../schemas/cards/cardBlockSchema.ts";
import { CardText } from "../../../../schemas/cards/CardText.ts";

export interface CardInputNoteProps {
  block: CardBlock;
  title?: string;
  answer?: CardAnswer;
}

/**
 * Where a card's input stood in the bot's message (#E249): the input itself
 * docks in the tray above the composer, for the member who asked; the
 * message keeps one line of what was asked, then of the answer taken.
 */
const CardInputNote = (props: CardInputNoteProps) => {
  const { tr } = useI18n();
  const answer = props.answer;
  if (answer) {
    return (
      <p
        className="text-muted-foreground flex items-start gap-1.5 text-xs"
        data-testid="card-input-answered"
      >
        <CircleCheck
          className="text-success-text mt-px size-3.5 shrink-0"
          aria-hidden="true"
        />
        <span>
          {answer.byName
            ? tr("chat.card.answeredBy", {
                args: [
                  answer.byName,
                  CardText.answer(answer.value, props.block),
                ],
              })
            : tr("chat.card.answered", {
                args: [CardText.answer(answer.value, props.block)],
              })}
        </span>
      </p>
    );
  }
  return (
    <p
      className="text-muted-foreground flex items-start gap-1.5 text-xs"
      data-testid="card-input-asked"
    >
      <MessageCircleQuestion
        className="mt-px size-3.5 shrink-0"
        aria-hidden="true"
      />
      <span>
        {tr("chat.card.asked", {
          args: [CardText.question(props.block, props.title)],
        })}
      </span>
    </p>
  );
};

export default CardInputNote;
