import type {
  AiController,
  AiMessageResource,
  AiPendingCallResource,
  AiStreamEvent,
} from "alepha/api/ai";
import {
  type RunResult,
  useAction,
  useAlepha,
  useClient,
  useQueryClient,
} from "alepha/react";
import { useRouter } from "alepha/react/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { aiContextAtom } from "./aiContextAtom.ts";
import { AiFormRegistry } from "./AiFormRegistry.ts";

/**
 * The state and actions of an assistant conversation, without any UI: what
 * `<AiChat />` is built on, for an app that wants its own.
 *
 * - `send(message)` starts a turn in the current conversation (a new one
 *   first), with the current route and the innermost `useAiContext()`.
 * - A turn that pauses on a mutation sets `pending`; `approve()` or `deny()`
 *   answers it with the call id only, never the input: the server runs the
 *   input it stored.
 * - A turn that pauses on a client tool runs it here and resumes with its
 *   result, on its own: `navigate` (by page name, through the typed router),
 *   `fillForm` (only a form offered with `useAiContext({ form })`, never
 *   submitted), and any `clientTools` the app passes.
 * - `open(id)` loads a stored conversation; `open()` starts a new one, and
 *   `start(message)` starts one with a first message.
 * - A new `persona` (or `scope`) is a new conversation: the running turn is cancelled and
 *   the conversation starts empty, with no remount, so what holds the chat
 *   (a dragged card, full screen) stays as it was.
 *
 * Every action resolves a `RunResult` and never rejects, as `useAction` does.
 */
export const useAiChat = (options: UseAiChatOptions = {}): UseAiChat => {
  const api = useClient<AiController>();
  const alepha = useAlepha();
  const forms = useMemo(() => AiFormRegistry.of(alepha), [alepha]);
  const router = useRouter<any>();
  const queries = useQueryClient();
  const [conversationId, setConversationId] = useState<string | undefined>(
    options.conversationId,
  );
  const [items, setItems] = useState<AiChatItem[]>([]);
  const [streaming, setStreaming] = useState("");
  const [activity, setActivity] = useState<string | undefined>();
  const [pending, setPending] = useState<AiPendingCallResource | undefined>();
  const [error, setError] = useState<string | undefined>();
  // The id the next request uses, ahead of the render that shows it.
  const idRef = useRef<string | undefined>(options.conversationId);
  // Calls the user denied, so their result reads as cancelled, not failed.
  const deniedRef = useRef(new Set<string>());
  const counter = useRef(0);

  const push = useCallback((item: Omit<AiChatItem, "id">) => {
    counter.current += 1;
    const id = `local-${counter.current}`;
    setItems((current) => [...current, { id, ...item }]);
  }, []);

  /**
   * The page context a turn carries: the route, and the innermost page's
   * name and data. Sent on a chat and on every resume, since the server's
   * `allow` reads it to decide what the assistant is offered.
   */
  const pageContext = useCallback(() => {
    const stack = alepha.store.get(aiContextAtom) ?? [];
    const innermost = stack[stack.length - 1];
    return {
      route: router.pathname,
      page: innermost?.page,
      data: innermost?.data,
    };
  }, [alepha, router]);

  /**
   * Run a client tool the turn paused on, and return its result. A failure
   * is a result too: the model reads it and recovers.
   */
  const runClientTool = useCallback(
    async (name: string, input: Record<string, unknown>) => {
      try {
        if (options.clientTools?.[name]) {
          return { ok: true, result: await options.clientTools[name](input) };
        }
        if (name === "navigate") {
          await router.push(String(input.page), {
            params: (input.params as Record<string, string>) ?? {},
          });
          return { ok: true, page: input.page };
        }
        if (name === "fillForm") {
          const stack = alepha.store.get(aiContextAtom) ?? [];
          const formId = stack.findLast((it) => it.formId)?.formId;
          const form = formId ? forms.get(formId) : undefined;
          if (!form) {
            return {
              ok: false,
              error: "No form on this page accepts being filled.",
            };
          }
          return {
            ok: true,
            ...forms.fill(
              form,
              (input.values as Record<string, unknown>) ?? {},
            ),
            submitted: false,
          };
        }
        return { ok: false, error: `Unknown client tool '${name}'.` };
      } catch (cause) {
        return {
          ok: false,
          error: cause instanceof Error ? cause.message : String(cause),
        };
      }
    },
    [alepha, forms, router, options.clientTools],
  );

  /**
   * Read one stream to its end, then follow a client-tool pause with a
   * resume, until the turn stops or waits on the user.
   */
  const consume = useCallback(
    async (
      first: AsyncIterable<AiStreamEvent>,
      signal: AbortSignal,
    ): Promise<void> => {
      let stream: AsyncIterable<AiStreamEvent> | undefined = first;
      let ranTools = false;
      const succeeded: string[] = [];
      while (stream) {
        let text = "";
        let clientCall: AiPendingCallResource | undefined;
        for await (const event of stream) {
          // Cancelled (stopped, or the persona changed): what was already
          // read belongs to a turn nobody shows any more.
          if (signal.aborted) return;
          if (event.type === "conversation" && event.conversationId) {
            idRef.current = event.conversationId;
            setConversationId(event.conversationId);
          } else if (event.type === "text" && event.text) {
            text += event.text;
            setStreaming(text);
          } else if (event.type === "tool_call") {
            setActivity(event.name);
          } else if (event.type === "tool_result") {
            ranTools = true;
            if (!event.isError && event.name) {
              succeeded.push(event.name);
            }
            setActivity(undefined);
            push({
              role: "tool",
              content: "",
              name: event.name,
              isError: event.isError,
              denied: Boolean(
                event.callId && deniedRef.current.has(event.callId),
              ),
              ...(event.summary ? { summary: event.summary } : {}),
            });
          } else if (event.type === "confirm") {
            setPending({
              callId: event.callId ?? "",
              name: event.name ?? "",
              input: event.input ?? {},
              kind: "confirm",
            });
          } else if (event.type === "client_tool") {
            clientCall = {
              callId: event.callId ?? "",
              name: event.name ?? "",
              input: event.input ?? {},
              kind: "client_tool",
            };
          } else if (event.type === "error") {
            setError(event.message ?? event.name ?? "The assistant failed");
          }
          // The model ran out of output tokens (or of steps): the reply is
          // marked, so it reads as cut short and not as a finished answer.
          const cut = event.type === "end" && event.reason === "length";
          if (
            (text && (event.type === "tool_call" || event.type === "end")) ||
            cut
          ) {
            push({ role: "assistant", content: text, ...(cut ? { cut } : {}) });
            text = "";
            setStreaming("");
          }
        }
        setActivity(undefined);
        stream = undefined;
        if (ranTools) {
          // What the assistant ran may have changed what the page shows.
          for (const key of options.invalidates ?? []) {
            queries.invalidate(key);
          }
          if (succeeded.length) {
            options.onToolsRan?.(succeeded.splice(0));
          }
          ranTools = false;
        }
        if (clientCall && idRef.current) {
          const result = await runClientTool(clientCall.name, clientCall.input);
          stream = await api.resume(
            {
              params: { id: idRef.current },
              body: {
                callId: clientCall.callId,
                result,
                context: pageContext(),
                ...(options.persona ? { persona: options.persona } : {}),
              },
            },
            { request: { signal } },
          );
        }
      }
    },
    [
      api,
      push,
      runClientTool,
      queries,
      options.invalidates,
      options.onToolsRan,
      options.persona,
      pageContext,
    ],
  );

  const send = useAction<[message: string]>(
    {
      handler: async ({ signal }, message) => {
        setError(undefined);
        push({ role: "user", content: message });
        const stream = await api.chat(
          {
            body: {
              conversationId: idRef.current,
              message,
              assistant: options.assistant,
              context: pageContext(),
              ...(options.persona ? { persona: options.persona } : {}),
              ...(options.scope !== undefined ? { scope: options.scope } : {}),
            },
          },
          { request: { signal } },
        );
        await consume(stream, signal);
      },
      onError: (cause) => setError(cause.message),
    },
    [
      api,
      consume,
      options.assistant,
      options.persona,
      options.scope,
      push,
      pageContext,
    ],
  );

  const answer = useAction<[decision: "approve" | "deny"]>(
    {
      handler: async ({ signal }, decision) => {
        if (!pending || !idRef.current) {
          return;
        }
        setError(undefined);
        const callId = pending.callId;
        if (decision === "deny") {
          deniedRef.current.add(callId);
        }
        setPending(undefined);
        const stream = await api.resume(
          {
            params: { id: idRef.current },
            body: {
              callId,
              decision,
              context: pageContext(),
              ...(options.persona ? { persona: options.persona } : {}),
            },
          },
          { request: { signal } },
        );
        await consume(stream, signal);
      },
      onError: (cause) => setError(cause.message),
    },
    [api, consume, pending, options.persona, pageContext],
  );

  const open = useAction<[id?: string]>(
    {
      handler: async ({ signal }, id) => {
        setError(undefined);
        setStreaming("");
        setPending(undefined);
        idRef.current = id;
        setConversationId(id);
        if (!id) {
          setItems([]);
          return;
        }
        const detail = await api.getConversation(
          { params: { id } },
          { request: { signal } },
        );
        // Cancelled while it loaded (another persona, a new conversation):
        // the conversation it read is no longer the one shown.
        if (signal.aborted) return;
        setItems(
          detail.messages.map((message: AiMessageResource) => ({
            id: message.id,
            role: message.role,
            content: message.content,
            name: message.name,
            isError: message.isError,
            // `alepha/ai`'s AI_CALL_DENIED: a stored denial keeps this text.
            denied:
              message.role === "tool" &&
              message.content === "Denied by the user.",
          })),
        );
        setPending(detail.conversation.pendingCall);
      },
      onError: (cause) => setError(cause.message),
    },
    [api],
  );

  /**
   * End the running turn: abort the request, keep what already streamed.
   */
  const stop = () => {
    send.cancel();
    answer.cancel();
    setActivity(undefined);
    if (streaming) {
      push({ role: "assistant", content: streaming });
    }
    setStreaming("");
  };

  /**
   * Forget the conversation at once: what runs is cancelled, and the next
   * turn starts a new one.
   */
  const reset = () => {
    send.cancel();
    answer.cancel();
    open.cancel();
    setActivity(undefined);
    setError(undefined);
    setStreaming("");
    setPending(undefined);
    idRef.current = undefined;
    setConversationId(undefined);
    setItems([]);
  };

  // Another persona answers, or another scope holds the chat: a new
  // conversation, the old turn dropped.
  const persona = useRef(options.persona);
  const scope = useRef(options.scope);
  useEffect(() => {
    if (
      persona.current === options.persona &&
      scope.current === options.scope
    ) {
      return;
    }
    persona.current = options.persona;
    scope.current = options.scope;
    reset();
  }, [options.persona, options.scope]);

  return {
    conversationId,
    items,
    streaming,
    activity,
    pending,
    error,
    loading: send.loading || answer.loading || open.loading,
    answering: send.loading || answer.loading,
    send: (message) => send.run(message),
    approve: () => answer.run("approve"),
    deny: () => answer.run("deny"),
    open: (id) => open.run(id),
    start: (message) => {
      reset();
      return send.run(message);
    },
    stop,
  };
};

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Options of {@link useAiChat}.
 */
export interface UseAiChatOptions {
  /**
   * The `$ai` to talk to, when the app declares several.
   */
  assistant?: string;
  /**
   * A persona of the assistant the app defines (an agent, by id), sent with
   * every turn and resume as `persona`: the server's `AiController.overrides`
   * resolves it. A new persona is a new conversation, started in place: the
   * running turn is cancelled and the conversation starts empty.
   */
  persona?: string;
  /**
   * What the conversation belongs to in the app (a project's id, say), sent
   * with a turn that starts one, so the server records it. With a scope,
   * the history lists only that scope's conversations with the current
   * persona (or with none). A new scope is a new conversation, as a new
   * persona is.
   */
  scope?: string;
  /**
   * A stored conversation to continue.
   */
  conversationId?: string;
  /**
   * Query keys to invalidate after a turn ran a tool, so the page re-reads
   * what the assistant may have changed (`[["notes"]]`).
   */
  invalidates?: unknown[][];
  /**
   * Called after a stream in which tools ran, with the names of those that
   * succeeded, for what `invalidates` cannot reach: a page whose data its
   * route loaders fill re-runs them (`router.invalidate()`) after a write.
   */
  onToolsRan?: (names: string[]) => void;
  /**
   * The app's own client tools, by name, beside `navigate` and `fillForm`.
   * The result goes back to the model.
   */
  clientTools?: Record<string, (input: Record<string, unknown>) => unknown>;
}

/**
 * One line of the conversation as shown.
 */
export interface AiChatItem {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  /**
   * When the line was written, as an ISO datetime: filled by an app whose
   * chat hook reads stored messages, for `renderMessageActions` to show the
   * reply's age. The panel itself draws nothing from it.
   */
  createdAt?: string;
  /**
   * Files the user sent with a `user` line: drawn above its text by the
   * panel's `renderFiles`, or as a list of links without it.
   */
  files?: AiChatFile[];
  /**
   * A `user` line the app posted for an event, not something a person
   * typed (a session woken on a timer, for one): drawn as one compact,
   * muted row reading this text, in place of the bubble.
   */
  notice?: string;
  /**
   * A `user` line somebody else wrote, in a conversation several people read:
   * unlike the reader's own, it does not bring a thread they scrolled up back
   * to its end.
   */
  byOther?: boolean;
  /**
   * The tool, on a `tool` line.
   */
  name?: string;
  isError?: boolean;
  /**
   * A `tool` line the user refused on its confirmation card: an error to the
   * model, a cancellation to the user.
   */
  denied?: boolean;
  /**
   * An `assistant` line the model did not finish: the turn ended on its
   * output limit (`reason: "length"`). Known for a reply streamed in this
   * session only; a stored conversation does not keep it.
   */
  cut?: boolean;
  /**
   * A `tool` line's summary of what it did (`$ai`'s `summarize`). Known for
   * a call made in this session only; a stored conversation does not keep
   * it.
   */
  summary?: string;
  /**
   * Optional rich trace metadata on a `tool` line (#Q5419).
   */
  stepId?: string;
  kind?: "read" | "shell" | "mcp" | "edit" | "other";
  detail?: string;
  result?: string;
  startedAt?: string;
  durationMs?: number;
  previewTruncated?: boolean;
  running?: boolean;
  /**
   * A running `tool` line whose work goes on in the background while the
   * turn does something else.
   */
  background?: boolean;
  turnStartedAt?: string;
  turnFinishedAt?: string;
  jobUrl?: string;
  /**
   * An app's own typed payload for a `tool` line, opaque to the panel: the
   * app reads it back from `items` to draw a card of its own beside the
   * trace (`renderToolExtra`).
   */
  card?: unknown;
}

/**
 * A file sent with a user's message: an app with attachments fills it in
 * its own chat hook.
 */
export interface AiChatFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /**
   * Where the file is read, for its link or its thumbnail.
   */
  url: string;
}

/**
 * What {@link useAiChat} returns.
 */
export interface UseAiChat {
  conversationId?: string;
  items: AiChatItem[];
  /**
   * The assistant's reply as it streams, before it lands in `items`.
   */
  streaming: string;
  /**
   * Changes when `items` was read again as a whole, after a lost connection:
   * what is new in it shows at once instead of flowing in.
   */
  revision?: number;
  /**
   * The tool running right now, for a progress line.
   */
  activity?: string;
  /**
   * The mutation waiting for the user, with the input the server stored.
   */
  pending?: AiPendingCallResource;
  error?: string;
  loading: boolean;
  /**
   * A turn is running: a message sent or a card answered, not a stored
   * conversation loading.
   */
  answering: boolean;
  send: (message: string) => Promise<RunResult<void>>;
  approve: () => Promise<RunResult<void>>;
  deny: () => Promise<RunResult<void>>;
  open: (id?: string) => Promise<RunResult<void>>;
  /**
   * Start a new conversation with `message`, whatever runs: the running turn
   * is cancelled, and the conversation it was in left as stored.
   */
  start: (message: string) => Promise<RunResult<void>>;
  /**
   * End the running turn and keep what already streamed.
   */
  stop: () => void;
}
