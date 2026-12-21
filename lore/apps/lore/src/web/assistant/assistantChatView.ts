import type { AiChatFile, AiChatItem, UseAiChat } from "@alepha/ui/ai";
import type { ChatMessageResource } from "@lore/chat/schemas";

import {
  type AssistantCardStepPayload,
  AssistantCards,
} from "./cards/AssistantCards.ts";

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
 * A step's own start and end, for a run of steps drawn between two pieces
 * of text: its line times that run, not the whole turn.
 */
const stepTimes = (step: {
  startedAt?: string;
  durationMs?: number;
}): { turnStartedAt?: string; turnFinishedAt?: string } => {
  if (!step.startedAt) return {};
  const started = Date.parse(step.startedAt);
  return {
    turnStartedAt: step.startedAt,
    ...(step.durationMs !== undefined && Number.isFinite(started)
      ? {
          turnFinishedAt: new Date(started + step.durationMs).toISOString(),
        }
      : {}),
  };
};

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
    // The cards the answer showed (#E249), one per `card_show` call that
    // went through, in order: each is drawn under its step.
    let cardsShown = 0;

    const loreCardOf = (step: { name: string; state: string }) => {
      if (!AssistantCards.isCardTool(step.name) || step.state !== "done") {
        return {};
      }
      const at = cardsShown;
      cardsShown += 1;
      const card = msg.cards?.[at];
      return card
        ? {
            card: {
              loreCard: {
                messageId: msg.id,
                roomId: msg.roomId,
                index: at,
                card,
              },
            } satisfies AssistantCardStepPayload,
          }
        : {};
    };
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
        ...loreCardOf(step),
        ...(flowing
          ? stepTimes(step)
          : {
              ...(run?.startedAt ? { turnStartedAt: run.startedAt } : {}),
              ...(run?.finishedAt ? { turnFinishedAt: run.finishedAt } : {}),
            }),
      });
    };

    // A Job session's steps know where they fall in the text: the answer
    // reads as it was written, text and runs of steps in turn, each new
    // piece below the last. Without it (a chat's answer, an older job's),
    // the steps come first and the text after them.
    const flowing = tools.length > 0 && tools.every((t) => t.at !== undefined);
    let cursor = 0;
    let piece = 0;
    let lastPiece = -1;
    const pushText = (end: number) => {
      const text = msg.body.slice(cursor, end).trim();
      cursor = Math.max(cursor, end);
      if (!text) return;
      items.push({
        id: `${msg.id}-text-${piece}`,
        role: "assistant",
        content: text,
        createdAt: msg.createdAt,
      });
      lastPiece = items.length - 1;
      piece += 1;
    };
    const pushSteps = () => {
      for (let t = 0; t < tools.length; t += 1) {
        const step = tools[t];
        if (flowing) pushText(Math.min(step.at ?? 0, msg.body.length));
        if (step.state === "running" && run?.status === "running") {
          activity = step.name;
        }
        pushToolStep(step, t);
      }
    };
    // What is left of the text once its steps are placed.
    const rest = () => (flowing ? msg.body.slice(cursor).trim() : msg.body);

    // A Job session paused on its job's question (#Q5764) is no turn in
    // flight: the run ended, and the Ask card holds the question.
    if (
      run?.status === "running" ||
      (run?.status === "paused" && !run.pending)
    ) {
      hasActiveRun = true;
      activeAnswerId = msg.id;
      for (let t = 0; t < tools.length; t += 1) {
        if (tools[t].state === "running") activity = tools[t].name;
      }
      pushSteps();
      const live = rest();
      if (live) {
        streaming = live;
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

    pushSteps();

    const last = rest();
    if (run?.status === "failed" && isLast && last) {
      latestFailure = last.replace(/^_+|_+$/g, "");
    } else if (last) {
      items.push({
        id: msg.id,
        role: "assistant",
        content: last,
        createdAt: msg.createdAt,
      });
    } else if (lastPiece >= 0) {
      // An answer that ends on its steps: its last piece of text carries the
      // message's id, the one item the message's actions go under.
      items[lastPiece] = { ...items[lastPiece], id: msg.id };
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
