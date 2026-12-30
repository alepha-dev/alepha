import { CardInputPanel, CardPin, CardView } from "@lore/chat/web";
import { CardFormat } from "@lore/core/schemas";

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
  /**
   * Opens a reference the card holds in the page's inspector, as the
   * replies' links do.
   */
  onReferenceClick?: (href: string) => boolean;
}

/**
 * A card a bot showed in the floating assistant or an Agents session
 * (#E249, #Q5879), drawn through `AiChatPanel`'s `renderToolCard`: the
 * room's `CardView` where its `card_show` step fell, or, for the entry
 * `deriveView` puts at the end of an answer whose card waits (#Q5914), its
 * input (a personal conversation has one member, who asked), which answers
 * through the same endpoint as a room's tray. The answer taken is the
 * member's next message: the card never repeats it (#Q6603).
 */
const AssistantCardStep = (props: AssistantCardStepProps) => {
  const { messageId, roomId, index, card, input } = props.payload.loreCard;
  if (!input) {
    return (
      <div data-testid="assistant-card-step">
        <CardView
          card={card}
          action={
            <CardPin
              projectId={props.projectId}
              roomId={roomId}
              messageId={messageId}
              cardIndex={index}
              card={card}
            />
          }
          projectId={props.projectId}
          projectSlug={props.projectSlug}
          onReferenceClick={props.onReferenceClick}
          renderMarkdown={(markdown) => (
            <AssistantReply
              content={markdown}
              projectId={props.projectId}
              projectSlug={props.projectSlug}
              onReferenceClick={props.onReferenceClick}
            />
          )}
        />
      </div>
    );
  }
  const asked = CardFormat.inputOf(CardFormat.narrow(card));
  return asked ? (
    <CardInputPanel
      projectId={props.projectId}
      roomId={roomId}
      messageId={messageId}
      cardIndex={index}
      title={card.title}
      block={asked.block}
      botName={props.botName}
    />
  ) : null;
};

export default AssistantCardStep;
