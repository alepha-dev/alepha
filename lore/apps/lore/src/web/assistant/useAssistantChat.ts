import { type AiChatFile, aiContextAtom, type UseAiChat } from "@alepha/ui/ai";
import type {
  ChatAssistantController,
  ChatMessageController,
  ChatMessageResource,
} from "@lore/chat/api";
import { ChatFeedHub } from "@lore/chat/web";
import { BotConsent, MemberFeedHub } from "@lore/core/web";
import { AlephaError } from "alepha";
import {
  type RunResult,
  useAction,
  useAlepha,
  useClient,
  useInject,
  useQueryClient,
} from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { deriveView, type OptimisticUserMessage } from "./assistantChatView.ts";

/**
 * The assistant's conversation, and its one addition to `UseAiChat`
 * (#Q5160): a message sent with files uploaded for it.
 */
export interface UseAssistantChat extends UseAiChat {
  messages: ChatMessageResource[];
  jobIdByMessageId: Record<string, string>;
  /**
   * Aligns the chat's tracked agent scope without wiping the current
   * conversation, used when loading `/<project>/sessions/<conversationId>`
   * directly for a project bot (#Q5579).
   */
  adoptAgent: (agentId: string | undefined) => void;
  sendWithFiles: (
    message: string,
    files: AiChatFile[],
    overrides?: {
      modelOverride?: string | null;
      sourceOverride?: "none" | "write" | null;
      hostOverride?: string;
      agentOverride?: string;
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
  const consent = useInject(BotConsent);
  const messageApi = useClient<ChatMessageController>();
  const { tr } = useI18n();
  const hub = useInject(ChatFeedHub);
  const alepha = useAlepha();
  const router = useRouter();
  const queries = useQueryClient();
  // A turn's own reads (its session, its conversation's row) go through the
  // member feed's `refresh` (#Q5924): the same turn moves its job, whose
  // `job.changed` frames ask for the same reads within a few milliseconds.
  const feed = useInject(MemberFeedHub);
  const readerId = useAuth().user?.id;

  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<ChatMessageResource[]>([]);
  // How many times they were read again: what that brings shows at once.
  const [revision, setRevision] = useState(0);
  const [optimisticUser, setOptimisticUser] = useState<
    OptimisticUserMessage | undefined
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
  // The other sessions' answers whose end already refreshed the list.
  const listedAnswers = useRef(new Set<string>());
  // The answers the feed moved while a send is in flight, by id. The reply
  // reads its answer as it starts, and a quick turn's end, or its wait on a
  // confirmation, may come by the feed first: the reply must not put it back
  // to running, since no later frame would move it again (#Q6121). A first
  // message's frames name a room not open yet, so they are kept here only.
  const sendingRef = useRef(false);
  const sendingAnswers = useRef(new Map<string, ChatMessageResource>());
  const optimisticCounter = useRef(0);
  const openSeqRef = useRef(0);
  const openingRoomIdRef = useRef<string | undefined>(undefined);

  const notifyToolsDone = useCallback(
    (msg: ChatMessageResource) => {
      if (msg.agentRun?.status !== "done") return;
      if (invalidatedAnswers.current.has(msg.id)) return;
      if (!observedLiveAnswers.current.has(msg.id)) return;
      invalidatedAnswers.current.add(msg.id);

      feed.refresh(["assistant-conversations", projectIdRef.current]);
      if (roomIdRef.current) {
        feed.refresh([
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
    [queries, feed],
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
        setRevision((current) => current + 1);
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
      const incoming = frame.message;
      if (sendingRef.current && incoming.agentRun) {
        sendingAnswers.current.set(incoming.id, incoming);
      }
      if (!roomIdRef.current || frame.roomId !== roomIdRef.current) {
        // A session left while it answered: its first answer names it, so the
        // list is read again (#Q5987).
        const run = incoming.agentRun?.status;
        if (
          (run === "done" || run === "failed") &&
          !listedAnswers.current.has(incoming.id)
        ) {
          listedAnswers.current.add(incoming.id);
          queries.invalidate(["assistant-conversations", projectIdRef.current]);
        }
        return;
      }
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
        feed.refresh(["assistant-conversations", projectIdRef.current]);
        if (roomIdRef.current) {
          feed.refresh([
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
          sourceOverride?: "none" | "write" | null;
          hostOverride?: string;
          agentOverride?: string;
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
        const seq = openSeqRef.current;
        optimisticCounter.current += 1;
        const optimisticId = `local-${optimisticCounter.current}`;

        setRequestError(undefined);
        setSending(true);
        sendingAnswers.current.clear();
        sendingRef.current = true;
        const idempotencyKey = crypto.randomUUID();
        setOptimisticUser({
          id: optimisticId,
          idempotencyKey,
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
              idempotencyKey,
              pageContext: pageContext(),
              ...(input.overrides?.modelOverride !== undefined
                ? { modelOverride: input.overrides.modelOverride }
                : {}),
              ...(input.overrides?.sourceOverride !== undefined
                ? { sourceOverride: input.overrides.sourceOverride }
                : {}),
              ...(input.overrides?.hostOverride
                ? { hostOverride: input.overrides.hostOverride }
                : {}),
              ...(input.overrides?.agentOverride
                ? { agentOverride: input.overrides.agentOverride }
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
          // The user opened a new or another session while the message was
          // being sent (#Q5895): list the room it went to, never reopen it.
          if (openSeqRef.current !== seq) {
            feed.refresh(["assistant-conversations", projectId]);
            return;
          }

          roomIdRef.current = res.roomId;
          setConversationId(res.roomId);
          setOptimisticUser(undefined);
          const live = res.answer && sendingAnswers.current.get(res.answer.id);
          const answer =
            live && live.agentRun?.status !== "running" ? live : res.answer;
          if (answer) {
            observedLiveAnswers.current.add(answer.id);
          }
          setMessages((current) => {
            const next = upsertMessage(current, res.message);
            return answer ? upsertMessage(next, answer) : next;
          });

          if (answer?.agentRun?.status === "done") {
            notifyToolsDone(answer);
          } else if (answer || !requestRoomId) {
            feed.refresh(["assistant-conversations", projectId]);
            feed.refresh(["assistant-session", projectId, res.roomId]);
          }
        } catch (err) {
          const error =
            err instanceof Error ? err : new AlephaError(String(err));
          if (openSeqRef.current === seq) {
            setOptimisticUser(undefined);
            setRequestError(error.message || "The assistant could not answer");
          }
          throw error;
        } finally {
          sendingRef.current = false;
          setSending(false);
        }
      },
    },
    [assistantApi, notifyToolsDone, pageContext, feed],
  );

  const sendToRoom = useCallback(
    (
      body: string,
      forcedRoomId: string | undefined,
      forcedAgentId: string | undefined,
      files?: AiChatFile[],
      overrides?: {
        modelOverride?: string | null;
        sourceOverride?: "none" | "write" | null;
        hostOverride?: string;
        agentOverride?: string;
      },
    ): Promise<RunResult<void>> =>
      consent.ask().then((agreed) =>
        agreed
          ? sendAction.run({
              body,
              forcedRoomId,
              forcedAgentId,
              files,
              overrides,
            })
          : { ok: false, reason: "cancelled" },
      ),
    [sendAction, consent],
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
        sourceOverride?: "none" | "write" | null;
        hostOverride?: string;
        agentOverride?: string;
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
      // A read this supersedes no longer says it ended.
      setOpening(false);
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
          setOpening(false);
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
    () =>
      deriveView(
        messages,
        optimisticUser,
        (wake) =>
          wake.event
            ? tr("assistant.wake.wokenOn", { args: [wake.event, wake.note] })
            : tr("assistant.wake.woken", { args: [wake.note] }),
        readerId,
      ),
    [messages, optimisticUser, tr, readerId],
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
    revision,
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
