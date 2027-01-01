import { Button } from "@alepha/ui";
import type { AiChatComposerProps, AiChatFile } from "@alepha/ui/ai";
import type {
  AssistantSessionResource,
  BotUnavailable,
} from "@lore/chat/schemas";
import { agentPokeSemantics } from "@lore/core/schemas";
import {
  ChatInput,
  type ChatInputCommand,
  type ChatInputReference,
  DiscussionAttachments,
  useChatInputDictation,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { AlertTriangle, Info, Pencil, Reply, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import AssistantKeptWork from "./AssistantKeptWork.tsx";
import AssistantSessionPills from "./AssistantSessionPills.tsx";
import AssistantUnavailableNotice from "./AssistantUnavailableNotice.tsx";
import AssistantWakeBanner from "./AssistantWakeBanner.tsx";
import { RUNNER_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantComposerProps extends AiChatComposerProps {
  /**
   * `/clear`: a new conversation, the current one left in the history.
   */
  onClear: () => void;
  /**
   * Uploads one file for the next message (#Q5160), `undefined` when it
   * failed (the toast says why). Absent, the box takes no file.
   */
  onUpload?: (file: File) => Promise<AiChatFile | undefined>;
  /**
   * Sends a message with the files uploaded for it, in place of `onSend`
   * when there are any (or when pre-turn-1 session overrides are attached).
   */
  onSendWithFiles?: (message: string, files: AiChatFile[]) => void;
  /**
   * Current conversation id (undefined before turn 1). Used to scope the
   * queued follow-up and session pills.
   */
  conversationId?: string;
  /**
   * Current agent id (undefined for `@lore`). Switching agents clears any
   * queued follow-up.
   */
  agentId?: string;
  /**
   * Whether `agentId` is a job-mode bot's (#E240), whose sessions are
   * agent jobs: `runner` is recognised without it.
   */
  jobAgent?: boolean;
  /**
   * Bay session metadata and chat skills from #Q5417's session action (#Q5422).
   */
  session?: AssistantSessionResource;
  /**
   * Why the bot cannot answer now (#Q6607): said above the box, which is off.
   */
  unavailable?: BotUnavailable;
  /**
   * Pre-turn-1 local session overrides (#Q5422).
   */
  draftOverrides?: {
    modelOverride?: string | null;
    sourceOverride?: "none" | "write" | null;
    hostOverride?: string;
    agentOverride?: string;
  };
  onSelectModel?: (modelOverride: string | null, agent?: string) => void;
  onSelectSource?: (sourceOverride: "none" | "write" | null) => void;
  onSelectMachine?: (hostId: string) => void;
  /**
   * The member holds what a session that writes asks (#Q6477): without it,
   * Read-write is shown, disabled, with the reason.
   */
  canWrite?: boolean;
  /**
   * `#` reference search backed by `SearchController.search` (#Q5422).
   */
  onSearchReferences?: (query: string) => Promise<ChatInputReference[]>;
  /**
   * Optional draft fill trigger from the expanded empty state (#Q5423):
   * whenever `id` changes, fills the textarea with `text` and focuses it
   * without sending.
   */
  draftFill?: { id: number; text: string };
  /**
   * Counts the new sessions started. A new one drops a message queued for a
   * chat that has no id yet, whose `conversationId` stays `undefined`.
   */
  draftSeq?: number;
  /**
   * A passage of a reply quoted with the selection popup (#Q5755): shown as
   * a chip above the box, sent as a markdown blockquote before the next
   * message, then cleared with `onClearQuote`.
   */
  quote?: string;
  onClearQuote?: () => void;
}

/**
 * The assistant's message box (#Q5088, #Q5422): Lore's one chat input, in place
 * of `AiChatComposer`, through `AiChatPanel`'s `renderComposer`. Supports `/`
 * commands & project chat skills, `#` reference picker (quests, folios, epics),
 * Model, `./src` and machine session override pills, file uploads, voice
 * dictation, and one client-side queued follow-up while a turn is running.
 *
 * What is typed lives here, so a re-render of the panel never drops it.
 */
const AssistantComposer = (props: AssistantComposerProps) => {
  const { tr } = useI18n();
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<AiChatFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const [queued, setQueued] = useState<
    { text: string; files: AiChatFile[] } | undefined
  >();
  const current = useRef(value);
  current.current = value;
  const dictation = useChatInputDictation(() => current.current, setValue);
  const root = useRef<HTMLDivElement>(null);
  const waiting = Boolean(props.waiting);
  const hostJob = props.session?.hostJob;
  const isJob =
    Boolean(props.jobAgent) ||
    props.session?.agent === RUNNER_AGENT_ID ||
    props.agentId === RUNNER_AGENT_ID ||
    Boolean(hostJob);
  const canSteerJob = !isJob || Boolean(hostJob?.canSteer);
  const jobQueued =
    isJob && (hostJob?.status === "queued" || Boolean(hostJob?.awaitsMachine));
  const jobRunning =
    isJob && (Boolean(props.busy) || hostJob?.status === "running");
  const liveSteer =
    isJob &&
    jobRunning &&
    Boolean(hostJob?.pokeable) &&
    canSteerJob &&
    !waiting;
  const jobReadOnly =
    isJob && (!canSteerJob || jobQueued || (jobRunning && !hostJob?.pokeable));
  const unavailable = isJob ? undefined : props.unavailable;
  const inputDisabled = waiting || jobReadOnly || Boolean(unavailable);
  const pokeSemantics = liveSteer
    ? agentPokeSemantics(props.session?.runner)
    : undefined;

  // Clear queued follow-up on conversation or agent switch, without dropping a
  // follow-up queued during turn 1 when `conversationId` transitions from
  // `undefined` to the newly created room id.
  const [prevScope, setPrevScope] = useState({
    conversationId: props.conversationId,
    agentId: props.agentId,
    draftSeq: props.draftSeq,
  });
  if (
    prevScope.agentId !== props.agentId ||
    prevScope.draftSeq !== props.draftSeq ||
    (prevScope.conversationId !== undefined &&
      prevScope.conversationId !== props.conversationId)
  ) {
    setPrevScope({
      conversationId: props.conversationId,
      agentId: props.agentId,
      draftSeq: props.draftSeq,
    });
    if (queued) setQueued(undefined);
  } else if (prevScope.conversationId !== props.conversationId) {
    setPrevScope({
      conversationId: props.conversationId,
      agentId: props.agentId,
      draftSeq: props.draftSeq,
    });
  }

  // Track Stop clicks so a stopped turn never auto-sends a queued follow-up.
  const stoppedRef = useRef(false);
  const wasBusyRef = useRef(Boolean(props.busy));
  const sendDueRef = useRef(false);

  const dispatchMessage = (message: string, files: AiChatFile[]) => {
    if (props.onSendWithFiles) {
      props.onSendWithFiles(message, files);
      return;
    }
    props.onSend(message);
  };
  const dispatchRef = useRef(dispatchMessage);
  dispatchRef.current = dispatchMessage;

  useEffect(() => {
    const isBusy = Boolean(props.busy);
    if (!wasBusyRef.current && isBusy) {
      stoppedRef.current = false;
    }
    const endedNaturally =
      wasBusyRef.current && !isBusy && !waiting && !stoppedRef.current;
    wasBusyRef.current = isBusy;
    if (isBusy || !queued) sendDueRef.current = false;
    else if (endedNaturally) sendDueRef.current = true;
    // Kept while the bot cannot answer, and sent once it can.
    if (sendDueRef.current && queued && !unavailable) {
      const next = queued;
      setQueued(undefined);
      dispatchRef.current(next.text, next.files);
    }
  }, [props.busy, waiting, queued, unavailable]);

  const [lastFillId, setLastFillId] = useState<number | undefined>();
  if (props.draftFill && props.draftFill.id !== lastFillId) {
    setLastFillId(props.draftFill.id);
    setValue(props.draftFill.text);
  }

  useEffect(() => {
    if (!props.draftFill) return;
    const text = props.draftFill.text;
    window.requestAnimationFrame(() => {
      const ta = root.current?.querySelector("textarea");
      if (ta) {
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(text.length, text.length);
      }
    });
  }, [props.draftFill?.id]);

  useEffect(() => {
    // Not on a touch screen, where a focused field opens the keyboard over
    // half the conversation before the reader asked to type.
    if (
      props.focusOnOpen &&
      !window.matchMedia?.("(pointer: coarse)").matches
    ) {
      root.current?.querySelector("textarea")?.focus({ preventScroll: true });
    }
  }, []);

  /**
   * Picked, pasted or dropped: each file is uploaded now, sent with the
   * next message.
   */
  const attach = async (files: File[]) => {
    if (!props.onUpload) return;
    for (const file of files) {
      setUploading((count) => count + 1);
      const uploaded = await props.onUpload(file).catch(() => undefined);
      setUploading((count) => count - 1);
      if (uploaded) setPending((held) => [...held, uploaded]);
    }
  };

  /**
   * The message as it goes out: the quoted passage first, as a markdown
   * blockquote, then what was typed (#Q5755).
   */
  const withQuote = (message: string): string => {
    const quote = props.quote?.trim();
    if (!quote) return message;
    const block = quote
      .split("\n")
      .map((line) => (line.trim() ? `> ${line}` : ">"))
      .join("\n");
    return message ? `${block}\n\n${message}` : block;
  };

  const send = () => {
    const message = value.trim();
    if (
      (!message && pending.length === 0) ||
      (props.busy && !liveSteer) ||
      inputDisabled ||
      uploading > 0
    ) {
      return;
    }
    dictation.abort();
    setValue("");
    const files = pending;
    if (files.length > 0) setPending([]);
    dispatchMessage(withQuote(message), files);
    if (props.quote) props.onClearQuote?.();
  };

  const canQueue = Boolean(
    !isJob &&
    props.busy &&
    !waiting &&
    !queued &&
    uploading === 0 &&
    (value.trim().length > 0 || pending.length > 0),
  );

  const queue = () => {
    const message = value.trim();
    if (!canQueue || (!message && pending.length === 0)) return;
    dictation.abort();
    setQueued({ text: withQuote(message), files: pending });
    setValue("");
    setPending([]);
    if (props.quote) props.onClearQuote?.();
  };

  const handleStop = () => {
    stoppedRef.current = true;
    props.onStop?.();
  };

  const commands: ChatInputCommand[] = [
    ...(!props.busy
      ? [
          {
            name: "clear",
            description: tr("assistant.command.clear"),
            run: props.onClear,
          },
        ]
      : []),
    ...(props.session?.skills ?? []).map((skill) => ({
      name: skill.name,
      description: skill.description || `/${skill.name}`,
      insert: `/${skill.name} `,
    })),
  ];

  const sessionLocked = Boolean(
    props.busy ||
    waiting ||
    props.session?.activeStatus === "running" ||
    props.session?.activeStatus === "paused",
  );

  const readonlyNotice = jobReadOnly
    ? !canSteerJob
      ? tr("assistant.job.readonly.permission", {
          args: [hostJob?.steerPermission ?? "prompt:run"],
        })
      : jobQueued
        ? tr("assistant.job.readonly.queued")
        : tr("assistant.job.readonly.notPokeable")
    : undefined;

  const placeholder = waiting
    ? tr("assistant.waiting")
    : jobReadOnly
      ? ""
      : liveSteer
        ? tr("assistant.job.steerPlaceholder")
        : isJob
          ? tr("assistant.job.resumePlaceholder")
          : (props.placeholder ?? tr("assistant.placeholder"));

  const canUpload = Boolean(props.onUpload) && !jobReadOnly && !unavailable;

  return (
    <div ref={root} data-testid="ai-chat-composer" className="space-y-1.5">
      <AssistantKeptWork kept={props.busy ? undefined : props.session?.kept} />
      <AssistantWakeBanner
        conversationId={props.conversationId}
        busy={props.busy}
      />
      {pokeSemantics === "interrupts" && (
        <div
          data-testid="assistant-steer-notice"
          data-semantics={pokeSemantics}
          className="text-muted-foreground flex items-center gap-1.5 px-1 text-xs"
        >
          <AlertTriangle className="text-warning size-3.5 shrink-0" />
          <span>{tr("assistant.job.steer.interrupts")}</span>
        </div>
      )}

      {unavailable && (
        <AssistantUnavailableNotice
          unavailable={unavailable}
          bot={props.session?.agent ?? props.agentId ?? "lore"}
        />
      )}

      {readonlyNotice && (
        <div
          data-testid="assistant-readonly-notice"
          className="text-muted-foreground flex items-center gap-1.5 px-1 text-xs"
        >
          <Info className="size-3.5 shrink-0" />
          <span>{readonlyNotice}</span>
        </div>
      )}

      {queued && (
        <div
          data-testid="assistant-queued-strip"
          className="bg-muted/60 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs"
        >
          <span className="text-muted-foreground shrink-0 font-medium">
            Queued
          </span>
          <span className="min-w-0 flex-1 truncate">
            {queued.text ||
              `${queued.files.length} file${queued.files.length === 1 ? "" : "s"}`}
          </span>
          {queued.files.length > 0 && queued.text && (
            <span className="text-muted-foreground shrink-0 font-mono text-[11px]">
              +{queued.files.length}
            </span>
          )}
          <Button
            type="button"
            variant="minimal"
            size="xs"
            data-testid="assistant-queued-edit"
            className="h-6 gap-1 px-1.5 text-xs"
            onClick={() => {
              setValue(queued.text);
              setPending(queued.files);
              setQueued(undefined);
              window.requestAnimationFrame(() => {
                root.current?.querySelector("textarea")?.focus();
              });
            }}
          >
            <Pencil className="size-3" />
            Edit
          </Button>
          <Button
            type="button"
            variant="minimal"
            size="xs"
            data-testid="assistant-queued-cancel"
            className="text-muted-foreground hover:text-foreground h-6 gap-1 px-1.5 text-xs"
            onClick={() => setQueued(undefined)}
          >
            <X className="size-3" />
            Cancel
          </Button>
        </div>
      )}

      {props.quote && (
        <div
          data-testid="assistant-quote-chip"
          className="bg-muted/60 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs"
        >
          <Reply
            className="text-muted-foreground size-3.5 shrink-0"
            aria-label={tr("assistant.quote.chip")}
          />
          <span
            className="text-muted-foreground min-w-0 flex-1 truncate italic"
            title={props.quote}
          >
            “{props.quote.replace(/\s+/g, " ").slice(0, 200)}”
          </span>
          <Button
            type="button"
            variant="minimal"
            size="xs"
            aria-label={tr("assistant.quote.remove")}
            data-testid="assistant-quote-remove"
            className="text-muted-foreground hover:text-foreground h-6 px-1"
            onClick={() => props.onClearQuote?.()}
          >
            <X className="size-3" />
          </Button>
        </div>
      )}

      <ChatInput
        value={value}
        onValueChange={setValue}
        label={tr("chat.composer.label")}
        placeholder={placeholder}
        disabled={inputDisabled}
        onSend={send}
        canSend={
          (!props.busy || liveSteer) &&
          !inputDisabled &&
          uploading === 0 &&
          (value.trim().length > 0 || pending.length > 0)
        }
        busy={props.busy}
        sendWhileBusy={liveSteer}
        onStop={handleStop}
        onQueue={!isJob && !waiting ? queue : undefined}
        canQueue={canQueue}
        queueLabel="Queue follow-up"
        sendLabel={
          liveSteer ? tr("assistant.job.steerSend") : tr("chatInput.send")
        }
        dictation={dictation}
        // What a new session is asked with has to be readable, and it is what
        // a phone has no room for beside the mic and Send (#Q6865).
        toolbarStartOwnLine={!isJob && !props.conversationId}
        toolbarStart={
          // A job-mode bot's session (#E240) takes no override pills.
          props.session &&
          !isJob &&
          props.onSelectModel &&
          props.onSelectSource &&
          props.onSelectMachine ? (
            <AssistantSessionPills
              session={props.session}
              draftOverrides={props.draftOverrides}
              hasConversation={Boolean(props.conversationId)}
              locked={sessionLocked}
              canWrite={props.canWrite ?? false}
              onSelectModel={props.onSelectModel}
              onSelectSource={props.onSelectSource}
              onSelectMachine={props.onSelectMachine}
            />
          ) : undefined
        }
        {...(canUpload
          ? {
              attachments: (pending.length > 0 || uploading > 0) && (
                // The files waiting for the next message, inside the box
                // above the text: Lore Chat's tiles.
                <div
                  className="px-3 pt-3"
                  role="group"
                  aria-label={tr("chat.composer.files")}
                  data-testid="assistant-pending-files"
                >
                  <DiscussionAttachments
                    items={pending}
                    uploading={uploading}
                    onRemove={(id) =>
                      setPending((held) => held.filter((it) => it.id !== id))
                    }
                  />
                </div>
              ),
              onFiles: (files: File[]) => void attach(files),
              addLabel: tr("chat.composer.more"),
              attachLabel: tr("chat.composer.attach"),
            }
          : {})}
        commands={commands}
        references={
          props.onSearchReferences
            ? { search: props.onSearchReferences, label: "References" }
            : undefined
        }
        testIds={{
          input: "assistant-composer-input",
          dictate: "assistant-composer-dictate",
          add: "assistant-composer-more",
          fileInput: "assistant-file-input",
          send: "assistant-composer-send",
          stop: "assistant-composer-stop",
          queue: "assistant-composer-queue",
          commands: "assistant-composer-commands",
          references: "assistant-composer-references",
        }}
      />
    </div>
  );
};

export default AssistantComposer;
