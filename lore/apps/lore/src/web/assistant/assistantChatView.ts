import type { AiChatFile, AiChatItem, UseAiChat } from "@alepha/ui/ai";
import type { ChatMessageResource } from "@lore/chat/schemas";

/**
 * The member's message drawn while its send is in flight: `idempotencyKey`
 * is sent with it and stored on the message the server writes, which is how
 * the stored copy is recognised (#Q5754).
 */
export interface OptimisticUserMessage {
  id: string;
  idempotencyKey: string;
  body: string;
  files?: AiChatFile[];
}

/**
 * Projects personal chat room messages onto `<AiChatPanel>`'s `UseAiChat` view
 * state: finished messages & tool traces go into `items`, an active running or
 * paused turn surfaces `streaming`, `activity`, and `pending`.
 */
export const deriveView = (
  messages: ChatMessageResource[],
  optimisticUser?: OptimisticUserMessage,
  /**
   * How a wake's row reads (#Q5803), translated by the caller.
   */
  wakeNotice: (wake: NonNullable<ChatMessageResource["wake"]>) => string = (
    wake,
  ) => `Woken: ${wake.note}`,
) => {
  const items: AiChatItem[] = [];
  const jobIdByMessageId: Record<string, string> = {};
  let streaming = "";
  let activity: string | undefined;
  let pending: UseAiChat["pending"];
  let activeAnswerId: string | undefined;
  let hasActiveRun = false;
  let latestFailure: string | undefined;

  for (let index = 0; index < messages.length; index += 1) {
    const msg = messages[index];
    if (msg.authorId || (!msg.agent && !msg.agentRun)) {
      items.push({
        id: msg.id,
        role: "user",
        content: msg.body,
        createdAt: msg.createdAt,
        ...(msg.attachments.length ? { files: msg.attachments } : {}),
        // Lore woke the session (#Q5803): a row, not the member's bubble.
        ...(msg.wake ? { notice: wakeNotice(msg.wake) } : {}),
      });
      continue;
    }

    const run = msg.agentRun;
    if (run?.jobId) {
      jobIdByMessageId[msg.id] = run.jobId;
    }
    const isLast = index === messages.length - 1;
    const tools = run?.tools ?? [];

    const pushToolStep = (
      step: NonNullable<
        NonNullable<ChatMessageResource["agentRun"]>["tools"]
      >[number],
      t: number,
    ) => {
      items.push({
        id: `${msg.id}-tool-${t}`,
        role: "tool",
        content: "",
        name: step.name,
        isError: step.state === "failed",
        running: step.state === "running",
        ...(step.id ? { stepId: step.id } : {}),
        ...(step.kind ? { kind: step.kind } : {}),
        ...(step.target ? { detail: step.target } : {}),
        ...(step.preview !== undefined ? { result: step.preview } : {}),
        ...(step.startedAt ? { startedAt: step.startedAt } : {}),
        ...(step.durationMs !== undefined
          ? { durationMs: step.durationMs }
          : {}),
        ...(step.previewTruncated ? { previewTruncated: true } : {}),
        ...(step.summary ? { summary: step.summary } : {}),
        ...(step.card ? { card: step.card } : {}),
        ...(run?.startedAt ? { turnStartedAt: run.startedAt } : {}),
        ...(run?.finishedAt ? { turnFinishedAt: run.finishedAt } : {}),
      });
    };

    // A Job session paused on its job's question (#Q5764) is no turn in
    // flight: the run ended, and the Ask card holds the question.
    if (
      run?.status === "running" ||
      (run?.status === "paused" && !run.pending)
    ) {
      hasActiveRun = true;
      activeAnswerId = msg.id;
      for (let t = 0; t < tools.length; t += 1) {
        const step = tools[t];
        if (step.state === "running") {
          activity = step.name;
        }
        pushToolStep(step, t);
      }
      if (msg.body) {
        streaming = msg.body;
      }
      if (run.status === "paused" && run.tool) {
        pending = {
          callId: msg.id,
          name: run.tool,
          input: run.input ?? {},
          kind: "confirm",
        };
      }
      continue;
    }

    for (let t = 0; t < tools.length; t += 1) {
      pushToolStep(tools[t], t);
    }

    if (run?.status === "failed" && isLast && msg.body) {
      latestFailure = msg.body.replace(/^_+|_+$/g, "");
    } else if (msg.body) {
      items.push({
        id: msg.id,
        role: "assistant",
        content: msg.body,
        createdAt: msg.createdAt,
      });
    }
  }

  // The stored copy of the message just sent reaches `messages` by the live
  // `message.created` frame or by the send's reply, in either order: once a
  // stored message carries the optimistic one's key, the optimistic one is
  // left out, so the message is never drawn twice (#Q5754, as #Q5320 does
  // for rooms).
  const sentStored =
    !!optimisticUser &&
    messages.some(
      (msg) => msg.idempotencyKey === optimisticUser.idempotencyKey,
    );
  if (optimisticUser && !sentStored) {
    items.push({
      id: optimisticUser.id,
      role: "user",
      content: optimisticUser.body,
      ...(optimisticUser.files?.length ? { files: optimisticUser.files } : {}),
    });
  }

  return {
    items,
    jobIdByMessageId,
    streaming,
    activity,
    pending,
    activeAnswerId,
    hasActiveRun,
    latestFailure,
  };
};
