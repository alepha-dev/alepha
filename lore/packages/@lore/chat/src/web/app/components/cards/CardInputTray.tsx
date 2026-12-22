import type { ComposerTrayCard } from "@lore/core/web";

import CardInputPanel from "./CardInputPanel.tsx";

export interface CardInputTrayProps {
  projectId: number;
  roomId: string;
  cards: ComposerTrayCard[];
}

/**
 * The input cards a bot asked the reader (#E249), as one entry of the tray
 * above the composer (#Q5923): one panel each, oldest first.
 */
const CardInputTray = (props: CardInputTrayProps) => {
  return (
    <div className="flex flex-col gap-2" data-testid="card-input-tray">
      {props.cards.map((card) => (
        <CardInputPanel
          key={`${card.messageId}:${card.cardIndex}`}
          projectId={props.projectId}
          roomId={props.roomId}
          messageId={card.messageId}
          cardIndex={card.cardIndex}
          title={card.title}
          block={card.block}
          botName={card.botName}
        />
      ))}
    </div>
  );
};

export default CardInputTray;
