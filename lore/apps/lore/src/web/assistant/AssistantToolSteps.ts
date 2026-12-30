import type { AiChatItem } from "@alepha/ui/ai";
import type { ChatMessageResource } from "@lore/chat/schemas";
import type { TraceStepCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";

export interface AssistantToolStepsInput {
  messages: ReadonlyArray<ChatMessageResource>;
  /**
   * The conversation as it is drawn (`deriveView`).
   */
  items: ReadonlyArray<AiChatItem>;
  /**
   * The job behind each message, by its id.
   */
  jobIds?: Record<string, string>;
}

/**
 * Reads the tool calls of a conversation as the cards take them, a job's
 * session and a plain conversation alike.
 */
export class AssistantToolSteps {
  public static read(input: AssistantToolStepsInput): JobChildCardStep[] {
    const { messages, items, jobIds } = input;
    const steps: JobChildCardStep[] = [];
    // The questions a job's answer asked (#Q5764), drawn at the `ask`
    // steps that asked them, the latest at the last one. A harness that
    // names the call otherwise (ACP) gets it at the answer's last step, so
    // a waiting question always has its card.
    const askOf = new Map<string, NonNullable<JobChildCardStep["pending"]>>();
    for (const msg of messages) {
      const pending = msg.agentRun?.pending;
      if (!pending) continue;
      const asks = [...(msg.agentRun?.asked ?? []), pending].map((it) => ({
        ...it,
        messageId: msg.id,
      }));
      const tools = items.filter(
        (item) => item.role === "tool" && item.id.startsWith(`${msg.id}-tool-`),
      );
      const named = tools.filter((item) =>
        /(^|[._\s:-])ask$/i.test(item.name ?? ""),
      );
      const anchors = named.length ? named : tools.slice(-1);
      for (let k = 1; k <= Math.min(asks.length, anchors.length); k += 1) {
        askOf.set(anchors[anchors.length - k]!.id, asks[asks.length - k]!);
      }
    }
    // A tool line's id is `<message id>-tool-<n>` (`useAssistantChat`).
    const jobIdOf = (itemId: string): string | undefined =>
      jobIds?.[itemId.replace(/-tool-\d+$/, "")];
    // A run of consecutive tool calls is one folded trace (`AiChatPanel`'s
    // grouping): a message between two calls starts the next run.
    let run = -1;
    let inRun = false;
    for (const item of items) {
      if (item.role !== "tool") {
        inRun = false;
        continue;
      }
      if (!inRun) {
        run += 1;
        inRun = true;
      }
      if (!item.name) continue;
      steps.push({
        run,
        ...(item.stepId ? { id: item.stepId } : {}),
        name: item.name,
        state: item.running
          ? "running"
          : item.denied
            ? "denied"
            : item.isError
              ? "failed"
              : "done",
        ...(item.background ? { background: true } : {}),
        ...(item.detail ? { detail: item.detail } : {}),
        ...(item.result !== undefined ? { result: item.result } : {}),
        ...(item.summary ? { summary: item.summary } : {}),
        ...(item.startedAt ? { startedAt: item.startedAt } : {}),
        ...(item.kind ? { kind: item.kind } : {}),
        ...(item.durationMs !== undefined
          ? { durationMs: item.durationMs }
          : {}),
        ...(item.previewTruncated ? { previewTruncated: true } : {}),
        ...(item.card ? { card: item.card as TraceStepCard } : {}),
        ...(item.jobUrl ? { jobUrl: item.jobUrl } : {}),
        ...(jobIdOf(item.id) ? { jobId: jobIdOf(item.id) } : {}),
        ...(askOf.has(item.id) ? { pending: askOf.get(item.id)! } : {}),
      });
    }
    return steps;
  }
}
