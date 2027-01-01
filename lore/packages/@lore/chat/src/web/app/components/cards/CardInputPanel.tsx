import {
  type CardAnswerInput,
  type CardBlock,
  CardFormat,
  CardText,
} from "@lore/core/schemas";
import { BotConsent } from "@lore/core/web";
import { useAction, useClient, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { ChatMessageController } from "../../../../api/controllers/ChatMessageController.ts";
import CardInputForm from "./CardInputForm.tsx";
import CardInputOptions from "./CardInputOptions.tsx";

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
  const question = CardText.question(block, props.title);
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
      className="bg-card border-border flex flex-col gap-3 rounded-xl border p-4 max-sm:p-3"
      data-testid="card-input-panel"
      aria-label={tr("chat.card.asks", { args: [props.botName] })}
    >
      <div className="flex flex-col gap-0.5">
        <span aria-hidden className="text-muted-foreground text-xs">
          {tr("chat.card.asks", { args: [props.botName] })}
        </span>
        <h4 className="text-foreground text-[15px] leading-snug font-semibold text-balance">
          {question}
        </h4>
      </div>
      {buttons ? (
        <CardInputOptions
          options={buttons}
          recommended={
            block.type === "actions" || block.type === "choice"
              ? CardFormat.recommendedIndex(block)
              : undefined
          }
          loading={loading}
          onPick={(index) => send.run(buttons[index]!.input)}
        />
      ) : block.type === "choice" ||
        block.type === "field" ||
        block.type === "form" ? (
        <CardInputForm
          block={block}
          question={question}
          loading={loading}
          onAnswer={(input) => send.run(input)}
        />
      ) : null}
    </section>
  );
};

export default CardInputPanel;
