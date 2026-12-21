import { useMemo } from "react";

import { CardFormat } from "../../../../schemas/cards/CardFormat.ts";
import type { ChatMessageResource } from "../../../../schemas/index.ts";
import CardInputPanel from "./CardInputPanel.tsx";

export interface CardInputTrayProps {
  projectId: number;
  roomId: string;
  me?: string;
  messages: ChatMessageResource[];
  /**
   * A bot's name as the room shows it, by its answer.
   */
  botNameOf: (message: ChatMessageResource) => string;
}

/**
 * The pending-input tray on top of the message box (#E249): every input
 * card a bot asked the reader and nobody answered yet, oldest first. Only
 * the member who asked the bot sees them; the bot's message keeps a line
 * of what was asked.
 */
const CardInputTray = (props: CardInputTrayProps) => {
  const open = useMemo(
    () =>
      props.me
        ? props.messages.flatMap((message) =>
            message.agent &&
            !message.deletedAt &&
            message.agentRun?.mentionerId === props.me &&
            // The answer reaches the bot as its next turn: not while this
            // one still runs.
            message.agentRun?.status !== "running" &&
            message.agentRun?.status !== "paused"
              ? (message.cards ?? []).flatMap((card, cardIndex) => {
                  if (card.answer) return [];
                  const input = CardFormat.inputOf(CardFormat.narrow(card));
                  return input
                    ? [{ message, card, cardIndex, block: input.block }]
                    : [];
                })
              : [],
          )
        : [],
    [props.me, props.messages],
  );
  if (open.length === 0) return null;
  return (
    <div
      className="mx-3.5 mb-1.5 flex max-h-[45vh] flex-col gap-1.5 overflow-y-auto"
      data-testid="card-input-tray"
    >
      {open.map((it) => (
        <CardInputPanel
          key={`${it.message.id}:${it.cardIndex}`}
          projectId={props.projectId}
          roomId={props.roomId}
          messageId={it.message.id}
          cardIndex={it.cardIndex}
          title={it.card.title}
          block={it.block}
          botName={props.botNameOf(it.message)}
        />
      ))}
    </div>
  );
};

export default CardInputTray;
