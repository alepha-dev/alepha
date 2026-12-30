import {
  type AiChatContentRenderer,
  type AiChatToolLabel,
} from "@alepha/ui/ai";
import { LoreLens } from "@lore/core/web";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import type { ChatMessageResource } from "../../../schemas/index.ts";
import { BotUiRegistry } from "../services/BotUiRegistry.ts";
import AssistantWriteCard from "./AssistantWriteCard.tsx";
import BotTrace from "./BotTrace.tsx";
import CardPin from "./cards/CardPin.tsx";
import CardView from "./cards/CardView.tsx";

export interface BotAnswerProps {
  message: ChatMessageResource;
  me?: string;
  /**
   * Who asked the agent, as the room names them.
   */
  mentioner: string;
  deciding: boolean;
  onDecide: (decision: "approve" | "deny") => void;
  /**
   * Which half to draw: the tool trace, shown above the text, or what
   * follows the text (the thinking line and the card of a paused write).
   */
  part: "trace" | "after";
  /**
   * Draws the trace's done lines, whose references link (#Q4611).
   */
  renderContent?: AiChatContentRenderer;
  /**
   * Draws a card's Markdown as the answer's text is drawn (#E249).
   */
  renderMarkdown?: (markdown: string) => ReactNode;
  projectSlug?: string;
  /**
   * The project whose items the cards' references read, and whose
   * dashboards a card can be pinned to.
   */
  projectId?: number;
  /**
   * Takes a plain click on a card's reference, as on the answer's.
   */
  onReferenceClick?: (href: string) => boolean;
}

/**
 * The parts of an agent's answer around its text (#E161, #Q3956): the
 * trace of the tools it used, above the text, and below it the cards the
 * bot showed (#E249) and the card of a write it waits on.
 *
 * Everyone sees the card; only the member who asked can press it. The
 * server refuses anyone else too: the buttons are a courtesy, not the rule.
 */
const BotAnswer = (props: BotAnswerProps) => {
  const { tr } = useI18n();
  const registry = useInject(BotUiRegistry);
  const useToolLabel = registry.toolLabelHook();
  const labelOf = useToolLabel();
  const run = props.message.agentRun;
  if (!run) return null;

  const label: AiChatToolLabel = (name, state) => labelOf(name, state) ?? name;
  const tools = (run.tools ?? []).map((step) => ({
    ...(step.id ? { id: step.id } : {}),
    name: step.name,
    state: step.state,
    ...(step.kind ? { kind: step.kind } : {}),
    ...(step.target ? { detail: step.target } : {}),
    ...(step.preview !== undefined ? { result: step.preview } : {}),
    ...(step.startedAt ? { startedAt: step.startedAt } : {}),
    ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
    ...(step.previewTruncated ? { previewTruncated: true } : {}),
    ...(step.summary ? { summary: step.summary } : {}),
  }));
  const mine = !!props.me && run.mentionerId === props.me;
  const Card = run.tool
    ? (registry.card(run.tool) ?? AssistantWriteCard)
    : undefined;

  if (props.part === "trace") {
    return (
      <BotTrace
        tools={tools}
        busy={run.status === "running" && !props.message.body}
        startedAt={run.startedAt}
        finishedAt={run.finishedAt}
        label={label}
        renderContent={props.renderContent}
      />
    );
  }

  const cards = props.renderMarkdown ? (props.message.cards ?? []) : [];

  return (
    <>
      {cards.length > 0 && (
        // Empty when its one card only asked, and is answered.
        <div
          className="mt-2 flex flex-col gap-2 empty:hidden"
          data-testid="bot-cards"
        >
          {cards.map((card, index) => (
            <CardView
              // A card keeps its place in the answer: cards are only appended.
              key={index}
              card={card}
              renderMarkdown={props.renderMarkdown!}
              projectSlug={props.projectSlug}
              projectId={props.projectId}
              onReferenceClick={props.onReferenceClick}
              action={
                props.projectId !== undefined && (
                  <CardPin
                    projectId={props.projectId}
                    roomId={props.message.roomId}
                    messageId={props.message.id}
                    cardIndex={index}
                    card={card}
                  />
                )
              }
            />
          ))}
        </div>
      )}
      {run.status === "running" &&
        !props.message.body &&
        tools.length === 0 && (
          <p
            className="text-muted-foreground flex items-center gap-1.5 text-sm"
            data-testid="bot-thinking"
          >
            <LoreLens />
            {tr("chat.bot.thinking")}
          </p>
        )}
      {run.status === "paused" && Card && (
        <div className="mt-2 max-w-md" data-testid="bot-card">
          <fieldset disabled={!mine || props.deciding} className="contents">
            <Card
              pending={{
                callId: props.message.id,
                name: run.tool!,
                input: run.input ?? {},
                kind: "confirm",
              }}
              loading={props.deciding}
              onApprove={() => props.onDecide("approve")}
              onDeny={() => props.onDecide("deny")}
            />
          </fieldset>
          {!mine && (
            <p className="text-muted-foreground mt-1 text-xs">
              {tr("chat.bot.waitingFor", { args: [props.mentioner] })}
            </p>
          )}
        </div>
      )}
    </>
  );
};

export default BotAnswer;
