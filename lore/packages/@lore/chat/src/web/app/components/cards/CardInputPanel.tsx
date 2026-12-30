import { Button, cn } from "@alepha/ui";
import {
  type CardAnswerInput,
  type CardBlock,
  CardText,
} from "@lore/core/schemas";
import { BotConsent } from "@lore/core/web";
import { useAction, useClient, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useId } from "react";

import type { ChatMessageController } from "../../../../api/controllers/ChatMessageController.ts";
import CardInputForm from "./CardInputForm.tsx";

export interface CardInputPanelProps {
  projectId: number;
  roomId: string;
  messageId: string;
  cardIndex: number;
  title?: string;
  block: CardBlock;
  /**
   * Who asks: the bot's name, as the room shows it.
   */
  botName: string;
}

/**
 * One open input card in the tray above the composer (#E249): what the bot
 * asks, and its buttons, options or fields. An answer is posted once, as
 * the member's next message to the bot; the tray then clears in every tab
 * when the answered card comes back on the feed.
 */
const CardInputPanel = (props: CardInputPanelProps) => {
  const { tr } = useI18n();
  const api = useClient<ChatMessageController>();
  const consent = useInject(BotConsent);
  const descriptionId = useId();
  const send = useAction<[input: CardAnswerInput], void>(
    {
      handler: async (_context, input) => {
        if (!(await consent.ask())) return;
        await api.answerChatCard({
          params: {
            projectId: props.projectId,
            roomId: props.roomId,
            messageId: props.messageId,
            index: props.cardIndex,
          },
          body: input,
        });
      },
    },
    [api, props.projectId, props.roomId, props.messageId, props.cardIndex],
  );
  const block = props.block;
  const loading = send.loading;
  const buttons =
    block.type === "actions"
      ? block.buttons.map((it) => ({
          label: it.label,
          description: it.description,
          input: { posts: it.posts },
        }))
      : block.type === "choice" && !block.multiple
        ? block.options.map((it) => ({
            label: it.label,
            description: it.description,
            input: { choice: [it.label] },
          }))
        : undefined;

  return (
    <section
      className="bg-card border-border flex flex-col gap-2 rounded-lg border p-3"
      data-testid="card-input-panel"
      aria-label={tr("chat.card.asks", { args: [props.botName] })}
    >
      <p className="text-foreground text-sm">
        <span className="text-muted-foreground">
          {tr("chat.card.asks", { args: [props.botName] })}
        </span>{" "}
        <span className="font-medium">
          {CardText.question(block, props.title)}
        </span>
      </p>
      {buttons ? (
        <div className="flex flex-wrap gap-2">
          {buttons.map((button, index) => (
            <Button
              // A card's buttons keep their place.
              key={index}
              size="sm"
              variant={index === 0 ? "solid" : "outlined"}
              aria-label={button.label}
              aria-describedby={
                button.description ? `${descriptionId}-${index}` : undefined
              }
              className={cn(
                button.description &&
                  "h-auto max-w-full shrink flex-col items-start gap-0 py-1 text-start whitespace-normal",
              )}
              loading={loading}
              disabled={loading}
              data-testid="card-input-button"
              onClick={() => void send.run(button.input)}
            >
              <span>{button.label}</span>
              {/* Under the label rather than in a tooltip, which a phone
                  never shows (#Q6654). */}
              {button.description && (
                <span
                  id={`${descriptionId}-${index}`}
                  className="text-xs font-normal"
                >
                  {button.description}
                </span>
              )}
            </Button>
          ))}
        </div>
      ) : block.type === "choice" ||
        block.type === "field" ||
        block.type === "form" ? (
        <CardInputForm
          block={block}
          loading={loading}
          onAnswer={(input) => send.run(input)}
        />
      ) : null}
    </section>
  );
};

export default CardInputPanel;
