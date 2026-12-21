import {
  type AiChatContentRenderer,
  type AiChatToolLabel,
  type AiChatToolStep,
  AiChatToolTrace,
} from "@alepha/ui/ai";
import { LoreLens } from "@lore/core/web";

import { useChatToolSummary } from "../hooks/useChatToolSummary.ts";

export interface BotTraceProps {
  tools: ReadonlyArray<AiChatToolStep>;
  label: AiChatToolLabel;
  /**
   * The run still works and has written nothing yet: the line says
   * "Thinking…" between two calls, in its own row (#Q5215).
   */
  busy?: boolean;
  /**
   * Turn start/end timestamps for the live elapsed timer and total duration (#Q5419).
   */
  startedAt?: string;
  finishedAt?: string;
  /**
   * Link to the backing job transcript, gated on `machine:read` by the caller (#Q5419).
   */
  jobUrl?: string;
  /**
   * Draws a done line's reference (`#Q12`, #Q4611) as a link.
   */
  renderContent?: AiChatContentRenderer;
}

/**
 * The line over an agent's answer saying what it used (#E161): one summary,
 * "Read 6 quests, 1 folio", that opens on every step it took. While the run
 * works, the same line names the tool in flight, or "Thinking…", after it. Folded, nothing shows under it
 * (#Q4869): the agent's reply names what it wrote. Open, a write that ran
 * reads as its linked line ("Filed a quest #Q12", #Q4611), once. Drawn by
 * `@alepha/ui`'s `AiChatToolTrace`, as the assistant panel's runs are (#Q4212).
 */
const BotTrace = (props: BotTraceProps) => {
  const summary = useChatToolSummary();
  if (props.tools.length === 0) return null;
  return (
    <div className="mt-px mb-0.5" data-testid="bot-trace">
      <AiChatToolTrace
        tools={props.tools}
        busy={props.busy}
        startedAt={props.startedAt}
        finishedAt={props.finishedAt}
        jobUrl={props.jobUrl}
        label={props.label}
        summary={summary}
        renderContent={props.renderContent}
        spinner={<LoreLens />}
      />
    </div>
  );
};

export default BotTrace;
