import { CardFormat } from "@lore/chat/schemas";
import { CardInputPanel, CardView } from "@lore/chat/web";

import AssistantReply from "../AssistantReply.tsx";
import type { AssistantCardStepPayload } from "./AssistantCards.ts";

export interface AssistantCardStepProps {
  payload: AssistantCardStepPayload;
  projectId: number;
  projectSlug: string;
  /**
   * The bot's name, for the input's "Lore asks:".
   */
  botName: string;
}

/**
 * A card a bot showed in the floating assistant or an Agents session
 * (#E249, #Q5879), drawn under its `card_show` step through `AiChatPanel`'s
 * `renderToolCard`: the room's `CardView`, and, while it waits, its input
 * right under it (a personal conversation has one member, who asked), which
 * answers through the same endpoint as a room's tray. Once answered, the
 * card's note says what was taken, after a reload too.
 */
const AssistantCardStep = (props: AssistantCardStepProps) => {
  const { messageId, roomId, index, card } = props.payload.loreCard;
  const input = card.answer
    ? undefined
    : CardFormat.inputOf(CardFormat.narrow(card));
  return (
    <div className="flex flex-col gap-2" data-testid="assistant-card-step">
      <CardView
        card={card}
        projectSlug={props.projectSlug}
        renderMarkdown={(markdown) => (
          <AssistantReply
            content={markdown}
            projectId={props.projectId}
            projectSlug={props.projectSlug}
          />
        )}
      />
      {input && (
        <CardInputPanel
          projectId={props.projectId}
          roomId={roomId}
          messageId={messageId}
          cardIndex={index}
          title={card.title}
          block={input.block}
          botName={props.botName}
        />
      )}
    </div>
  );
};

export default AssistantCardStep;
