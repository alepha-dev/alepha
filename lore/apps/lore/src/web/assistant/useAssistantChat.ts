import {
  type AiChatFile,
  type AiChatItem,
  aiContextAtom,
  type UseAiChat,
} from "@alepha/ui/ai";
import type {
  ChatAssistantController,
  ChatMessageController,
  ChatMessageResource,
} from "@lore/chat/api";
import { ChatFeedHub } from "@lore/chat/web";
import { AlephaError } from "alepha";
import {
  type RunResult,
  useAction,
  useAlepha,
  useClient,
  useInject,
  useQueryClient,
} from "alepha/react";
import { useRouter } from "alepha/react/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * The assistant's conversation, and its one addition to `UseAiChat`
 * (#Q5160): a message sent with files uploaded for it.
 */
export interface UseAssistantChat extends UseAiChat {
  messages: ChatMessageResource[];
  jobIdByMessageId: Record<string, string>;
  /**
   * Aligns the chat's tracked agent scope without wiping the current
   * conversation, used when loading `/<project>/agents/<conversationId>`
   * directly for a project bot (#Q5579).
   */
  adoptAgent: (agentId: string | undefined) => void;
  sendWithFiles: (
    message: string,
    files: AiChatFile[],
    overrides?: {
      modelOverride?: string | null;
      sourceOverride?: "none" | null;
    },
  ) => Promise<RunResult<void>>;
}

export interface UseAssistantChatOptions {
  projectId: number;
  agentId?: string;
  invalidates?: unknown[][];
  onToolsRan?: (names: string[]) => void;
}

/**
 * Upserts one message into a chronological list by id.
 */
const upsertMessage = (
  current: ChatMessageResource[],
  incoming: ChatMessageResource,
): ChatMessageResource[] => {
  const index = current.findIndex((it) => it.id === incoming.id);
  if (index >= 0) {
    const next = current.slice();
    next[index] = incoming;
    return next;
  }
  return [...current, incoming].sort((a, b) => a.id.localeCompare(b.id));
};

/**
 * Projects personal chat room messages onto `<AiChatPanel>`'s `UseAiChat` view
 * state: finished messages & tool traces go into `items`, an active running or
 * paused turn surfaces `streaming`, `activity`, and `pending`.
 */
export const deriveView = (
  messages: ChatMessageResource[],
  optimisticUser?: { id: string; body: string; files?: AiChatFile[] },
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
        // A reply is dated by when its run finished, not when the message
        // was opened for it at the start of the turn (#Q5756).
        createdAt: run?.finishedAt ?? msg.createdAt,
      });
    }
  }

  if (optimisticUser) {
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

/**
 * Lore's host-session chat hook for the assistant float (#Q4898).
 *
 * Implements `@alepha/ui/ai`'s `UseAiChat` contract against `@lore/chat`'s
 * hidden personal rooms (`ChatAssistantController`, `ChatMessageController`)
 * and `ChatFeedHub` live frames — with zero calls to `alepha/api/ai`.
 */
export const useAssistantChat = (
  options: UseAssistantChatOptions,
): UseAssistantChat => {
  const assistantApi = useClient<ChatAssistantController>();
  const messageApi = useClient<ChatMessageController>();
  const hub = useInject(ChatFeedHub);
  const alepha = useAlepha();
  const router = useRouter();
  const queries = useQueryClient();

  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<ChatMessageResource[]>([]);
  const [optimisticUser, setOptimisticUser] = useState<
    { id: string; body: string; files?: AiChatFile[] } | undefined
  >();
  const [sending, setSending] = useState(false);
  const [opening, setOpening] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [requestError, setRequestError] = useState<string | undefined>();

  const roomIdRef = useRef<string | undefined>(undefined);
  const projectIdRef = useRef(options.projectId);
  projectIdRef.current = options.projectId;
  const agentIdRef = useRef(options.agentId);
  agentIdRef.current = options.agentId;
  const invalidatesRef = useRef(options.invalidates);
  invalidatesRef.current = options.invalidates;
  const onToolsRanRef = useRef(options.onToolsRan);
  onToolsRanRef.current = options.onToolsRan;

  // Tracks agent answer ids we already notified invalidations for so repeated
  // frames never loop `router.invalidate()`.
  const invalidatedAnswers = useRef(new Set<string>());
  // Tracks answer ids observed while in flight in this session, so opening an
  // old finished conversation from History does not re-invalidate the page.
  const observedLiveAnswers = useRef(new Set<string>());
  const optimisticCounter = useRef(0);
  const openSeqRef = useRef(0);
  const openingRoomIdRef = useRef<string | undefined>(undefined);

  const notifyToolsDone = useCallback(
    (msg: ChatMessageResource) => {
      if (msg.agentRun?.status !== "done") return;
      if (invalidatedAnswers.current.has(msg.id)) return;
      if (!observedLiveAnswers.current.has(msg.id)) return;
      invalidatedAnswers.current.add(msg.id);

      queries.invalidate([
        "assistant-conversations",
        projectIdRef.current,
        agentIdRef.current,
      ]);
      if (roomIdRef.current) {
        queries.invalidate([
          "assistant-session",
          projectIdRef.current,
          roomIdRef.current,
        ]);
      }

      const succeeded = (msg.agentRun.tools ?? [])
        .filter((step) => step.state === "done")
        .map((step) => step.name);
      if (succeeded.length === 0) return;

      for (const key of invalidatesRef.current ?? []) {
        queries.invalidate(key);
      }
      onToolsRanRef.current?.(succeeded);
    },
    [queries],
  );

  // Switching project or agent starts a fresh conversation in place without
  // unmounting the floating card (keeping drag position and fullscreen).
  const prevScope = useRef({
    projectId: options.projectId,
    agentId: options.agentId,
  });
  useEffect(() => {
    if (
      prevScope.current.projectId === options.projectId &&
      prevScope.current.agentId === options.agentId
    ) {
      return;
    }
    prevScope.current = {
      projectId: options.projectId,
      agentId: options.agentId,
    };
    openSeqRef.current += 1;
    openingRoomIdRef.current = undefined;
    roomIdRef.current = undefined;
    setConversationId(undefined);
    setMessages([]);
    setOptimisticUser(undefined);
    setSending(false);
    setOpening(false);
    setDeciding(false);
    setRequestError(undefined);
  }, [options.projectId, options.agentId]);

  const resyncAction = useAction<
    [params: { projectId: number; roomId: string }],
    void
  >(
    {
      handler: async (_ctx, params) => {
        const page = await messageApi.listChatMessages({
          params,
          query: { limit: 100 },
        });
        if (
          projectIdRef.current !== params.projectId ||
          roomIdRef.current !== params.roomId
        ) {
          return;
        }
        const chronological = page.items.toReversed();
        setMessages(chronological);
        for (const msg of chronological) {
          if (msg.agentRun?.status === "done") {
            notifyToolsDone(msg);
          }
        }
      },
    },
    [messageApi, notifyToolsDone],
  );

  // Subscribe to live frames for the open personal room (survives closing the
  // float card so header activity tracks running/waiting/unread).
  useEffect(() => {
    const offFrame = hub.onFrame((frame) => {
      if (frame.projectId !== projectIdRef.current) return;
      if (frame.type === "message.deleted") {
        if (!roomIdRef.current || frame.roomId !== roomIdRef.current) return;
        setMessages((current) =>
          current.filter((msg) => msg.id !== frame.messageId),
        );
        return;
      }
      if (
        frame.type !== "message.created" &&
        frame.type !== "message.updated"
      ) {
        return;
      }
      if (!roomIdRef.current || frame.roomId !== roomIdRef.current) return;
      const incoming = frame.message;
      if (
        incoming.agentRun?.status === "running" ||
        incoming.agentRun?.status === "paused"
      ) {
        observedLiveAnswers.current.add(incoming.id);
      }
      setMessages((current) => upsertMessage(current, incoming));
      if (incoming.agentRun?.status === "done") {
        notifyToolsDone(incoming);
      } else if (
        incoming.agentRun?.status === "failed" &&
        observedLiveAnswers.current.has(incoming.id)
      ) {
        queries.invalidate([
          "assistant-conversations",
          projectIdRef.current,
          agentIdRef.current,
        ]);
        if (roomIdRef.current) {
          queries.invalidate([
            "assistant-session",
            projectIdRef.current,
            roomIdRef.current,
          ]);
        }
      }
    });

    const offResync = hub.onResync(() => {
      const roomId = roomIdRef.current;
      const projectId = projectIdRef.current;
      if (!roomId || projectId <= 0) return;
      void resyncAction.run({ projectId, roomId });
    });

    return () => {
      offFrame();
      offResync();
    };
  }, [hub, notifyToolsDone, resyncAction]);

  const pageContext = useCallback(() => {
    const stack = alepha.store.get(aiContextAtom) ?? [];
    const innermost = stack[stack.length - 1];
    return {
      route: router.pathname,
      ...(innermost?.page ? { page: innermost.page } : {}),
      ...(innermost?.data ? { data: innermost.data } : {}),
    };
  }, [alepha, router]);

  const sendAction = useAction<
    [
      input: {
        body: string;
        forcedRoomId: string | undefined;
        forcedAgentId: string | undefined;
        files?: AiChatFile[];
        overrides?: {
          modelOverride?: string | null;
          sourceOverride?: "none" | null;
        };
      },
    ],
    void
  >(
    {
      handler: async (_ctx, input) => {
        const trimmed = input.body.trim();
        const files = input.files ?? [];
        if ((!trimmed && files.length === 0) || projectIdRef.current <= 0) {
          return;
        }
        const projectId = projectIdRef.current;
        const requestRoomId = input.forcedRoomId;
        const requestAgentId = input.forcedAgentId;
        optimisticCounter.current += 1;
        const optimisticId = `local-${optimisticCounter.current}`;

        setRequestError(undefined);
        setSending(true);
        setOptimisticUser({
          id: optimisticId,
          body: trimmed,
          ...(files.length ? { files } : {}),
        });

        try {
          const res = await assistantApi.sendAssistantMessage({
            params: { projectId },
            body: {
              ...(requestRoomId ? { roomId: requestRoomId } : {}),
              ...(requestRoomId
                ? {}
                : requestAgentId
                  ? { agentId: requestAgentId }
                  : {}),
              ...(trimmed ? { body: trimmed } : {}),
              ...(files.length
                ? { attachments: files.map((file) => file.id) }
                : {}),
              pageContext: pageContext(),
              ...(input.overrides?.modelOverride !== undefined
                ? { modelOverride: input.overrides.modelOverride }
                : {}),
              ...(input.overrides?.sourceOverride !== undefined
                ? { sourceOverride: input.overrides.sourceOverride }
                : {}),
            },
          });

          // If user switched project or agent mid-request, ignore stale response.
          if (
            projectIdRef.current !== projectId ||
            agentIdRef.current !== requestAgentId
          ) {
            return;
          }

          roomIdRef.current = res.roomId;
          setConversationId(res.roomId);
          setOptimisticUser(undefined);
          setMessages((current) => {
            let next = upsertMessage(current, res.message);
            if (res.answer) {
              observedLiveAnswers.current.add(res.answer.id);
              next = upsertMessage(next, res.answer);
            }
            return next;
          });

          if (res.answer?.agentRun?.status === "done") {
            notifyToolsDone(res.answer);
          } else if (res.answer || !requestRoomId) {
            queries.invalidate([
              "assistant-conversations",
              projectId,
              requestAgentId,
            ]);
            queries.invalidate(["assistant-session", projectId, res.roomId]);
          }
        } catch (err) {
          setOptimisticUser(undefined);
          const error =
            err instanceof Error ? err : new AlephaError(String(err));
          setRequestError(error.message || "The assistant could not answer");
          throw error;
        } finally {
          setSending(false);
        }
      },
    },
    [assistantApi, notifyToolsDone, pageContext, queries],
  );

  const sendToRoom = useCallback(
    (
      body: string,
      forcedRoomId: string | undefined,
      forcedAgentId: string | undefined,
      files?: AiChatFile[],
      overrides?: {
        modelOverride?: string | null;
        sourceOverride?: "none" | null;
      },
    ): Promise<RunResult<void>> =>
      sendAction.run({ body, forcedRoomId, forcedAgentId, files, overrides }),
    [sendAction],
  );

  const send = useCallback(
    (message: string) =>
      sendToRoom(message, roomIdRef.current, agentIdRef.current),
    [sendToRoom],
  );

  // Files uploaded for the message (#Q5160), sent with it in the same room.
  const sendWithFiles = useCallback(
    (
      message: string,
      files: AiChatFile[],
      overrides?: {
        modelOverride?: string | null;
        sourceOverride?: "none" | null;
      },
    ) =>
      sendToRoom(
        message,
        roomIdRef.current,
        agentIdRef.current,
        files,
        overrides,
      ),
    [sendToRoom],
  );

  const start = useCallback(
    async (message: string): Promise<RunResult<void>> => {
      openSeqRef.current += 1;
      openingRoomIdRef.current = undefined;
      roomIdRef.current = undefined;
      setConversationId(undefined);
      setMessages([]);
      setRequestError(undefined);
      return sendToRoom(message, undefined, agentIdRef.current);
    },
    [sendToRoom],
  );

  const openAction = useAction<[id?: string], void>(
    {
      handler: async (_ctx, id) => {
        const seq = ++openSeqRef.current;
        setRequestError(undefined);
        setOptimisticUser(undefined);
        if (!id) {
          openingRoomIdRef.current = undefined;
          roomIdRef.current = undefined;
          setConversationId(undefined);
          setMessages([]);
          return;
        }
        const projectId = projectIdRef.current;
        if (projectId <= 0) {
          openingRoomIdRef.current = undefined;
          return;
        }

        openingRoomIdRef.current = id;
        setOpening(true);
        try {
          const page = await messageApi.listChatMessages({
            params: { projectId, roomId: id },
            query: { limit: 100 },
          });
          if (
            projectIdRef.current !== projectId ||
            openSeqRef.current !== seq
          ) {
            return;
          }
          const chronological = page.items.toReversed();
          for (const msg of chronological) {
            if (
              msg.agentRun?.status === "running" ||
              msg.agentRun?.status === "paused"
            ) {
              observedLiveAnswers.current.add(msg.id);
            }
          }
          roomIdRef.current = id;
          setConversationId(id);
          setMessages(chronological);
        } catch (err) {
          if (openSeqRef.current !== seq) return;
          const error =
            err instanceof Error ? err : new AlephaError(String(err));
          setRequestError(error.message || "Could not open conversation");
          throw error;
        } finally {
          if (openSeqRef.current === seq) {
            openingRoomIdRef.current = undefined;
            setOpening(false);
          }
        }
      },
    },
    [messageApi],
  );

  const open = useCallback(
    (id?: string): Promise<RunResult<void>> => {
      // Deduplicate an open for the room already in flight or already active,
      // and supersede any slower open for a different room via `refetch` (#Q5667).
      if (id !== undefined) {
        if (
          openingRoomIdRef.current === id ||
          (openingRoomIdRef.current === undefined && roomIdRef.current === id)
        ) {
          return Promise.resolve({ ok: true, value: undefined });
        }
        openingRoomIdRef.current = id;
      } else {
        openingRoomIdRef.current = undefined;
      }
      return openAction.refetch(id);
    },
    [openAction],
  );

  const view = useMemo(
    () => deriveView(messages, optimisticUser),
    [messages, optimisticUser],
  );

  const decideAction = useAction<[decision: "approve" | "deny"], void>(
    {
      handler: async (_ctx, decision) => {
        const roomId = roomIdRef.current;
        const messageId = view.pending?.callId;
        const projectId = projectIdRef.current;
        if (!roomId || !messageId || projectId <= 0) return;
        setDeciding(true);
        setRequestError(undefined);
        try {
          await assistantApi.decideAssistantCall({
            params: { projectId, roomId, messageId },
            body: { decision },
          });
        } catch (err) {
          const error =
            err instanceof Error ? err : new AlephaError(String(err));
          setRequestError(error.message || "Could not submit decision");
          throw error;
        } finally {
          setDeciding(false);
        }
      },
    },
    [assistantApi, view.pending?.callId],
  );

  const approve = useCallback(
    () => decideAction.run("approve"),
    [decideAction],
  );
  const deny = useCallback(() => decideAction.run("deny"), [decideAction]);

  const stopAction = useAction(
    {
      handler: async () => {
        const roomId = roomIdRef.current;
        const projectId = projectIdRef.current;
        if (!roomId || projectId <= 0) return;
        await assistantApi.stopAssistantTurn({
          params: { projectId, roomId },
        });
      },
    },
    [assistantApi],
  );

  const stop = useCallback(() => {
    void stopAction.run();
  }, [stopAction]);

  const adoptAgent = useCallback((nextAgentId: string | undefined) => {
    prevScope.current = {
      ...prevScope.current,
      agentId: nextAgentId,
    };
    agentIdRef.current = nextAgentId;
  }, []);

  const answering = sending || view.hasActiveRun;
  // While paused on a confirmation card, `loading` must stay false so the
  // Approve / Deny buttons on the card remain interactive until clicked.
  const loading =
    sending || (view.hasActiveRun && !view.pending) || opening || deciding;
  const error = requestError ?? view.latestFailure;

  return {
    conversationId,
    messages,
    jobIdByMessageId: view.jobIdByMessageId,
    items: view.items,
    streaming: view.streaming,
    activity: view.activity,
    pending: view.pending,
    error,
    loading,
    answering,
    send,
    sendWithFiles,
    approve,
    deny,
    open,
    start,
    stop,
    adoptAgent,
  };
};
