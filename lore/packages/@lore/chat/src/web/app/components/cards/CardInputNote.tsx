import { type CardBlock, CardText } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { MessageCircleQuestion } from "lucide-react";

export interface CardInputNoteProps {
  block: CardBlock;
  title?: string;
}

/**
 * Where a card's input stood in the bot's message (#E249) while it waits: the
 * input itself docks in the tray above the composer, for the member who
 * asked, so the message says to everyone what was asked.
 */
const CardInputNote = (props: CardInputNoteProps) => {
  const { tr } = useI18n();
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
