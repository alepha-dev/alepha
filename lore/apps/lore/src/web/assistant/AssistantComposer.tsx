import type { AiChatComposerProps, AiChatFile } from "@alepha/ui/ai";
import {
  ChatInput,
  DiscussionAttachments,
  type I18n,
  useChatInputDictation,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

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
   * when there are any.
   */
  onSendWithFiles?: (message: string, files: AiChatFile[]) => void;
}

/**
 * The assistant's message box (#Q5088): Lore's one chat input, in place of
 * `AiChatComposer`, through `AiChatPanel`'s `renderComposer`. Enter sends,
 * the round button stops a running turn, the mic dictates where the browser
 * can, and `/clear` starts a new conversation. `+`, a paste or a drop
 * attach files to the next message, as in Lore Chat's composer (#Q5160):
 * shown above the text while they wait, and sending waits for an upload.
 *
 * What is typed lives here, so a re-render of the panel never drops it.
 */
const AssistantComposer = (props: AssistantComposerProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<AiChatFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const current = useRef(value);
  current.current = value;
  const dictation = useChatInputDictation(() => current.current, setValue);
  const root = useRef<HTMLDivElement>(null);
  const waiting = Boolean(props.waiting);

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

  const send = () => {
    const message = value.trim();
    if (
      (!message && pending.length === 0) ||
      props.busy ||
      waiting ||
      uploading > 0
    ) {
      return;
    }
    dictation.abort();
    setValue("");
    if (pending.length > 0 && props.onSendWithFiles) {
      const files = pending;
      setPending([]);
      props.onSendWithFiles(message, files);
      return;
    }
    props.onSend(message);
  };

  return (
    <div ref={root} data-testid="ai-chat-composer">
      <ChatInput
        value={value}
        onValueChange={setValue}
        label={tr("chat.composer.label")}
        placeholder={
          waiting
            ? tr("assistant.waiting")
            : (props.placeholder ?? tr("assistant.placeholder"))
        }
        disabled={waiting}
        onSend={send}
        canSend={
          !props.busy &&
          !waiting &&
          uploading === 0 &&
          (value.trim().length > 0 || pending.length > 0)
        }
        busy={props.busy}
        onStop={props.onStop}
        sendLabel={tr("chatInput.send")}
        dictation={dictation}
        {...(props.onUpload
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
        // Not while a turn runs: its answer would stream into the new
        // conversation. Stop it first, then clear.
        commands={
          props.busy
            ? []
            : [
                {
                  name: "clear",
                  description: tr("assistant.command.clear"),
                  run: props.onClear,
                },
              ]
        }
        testIds={{
          input: "assistant-composer-input",
          dictate: "assistant-composer-dictate",
          add: "assistant-composer-more",
          fileInput: "assistant-file-input",
          send: "assistant-composer-send",
          stop: "assistant-composer-stop",
          commands: "assistant-composer-commands",
        }}
      />
    </div>
  );
};

export default AssistantComposer;
