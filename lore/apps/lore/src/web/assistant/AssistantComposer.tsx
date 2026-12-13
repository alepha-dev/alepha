import type { AiChatComposerProps } from "@alepha/ui/ai";
import { ChatInput, type I18n, useChatInputDictation } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

export interface AssistantComposerProps extends AiChatComposerProps {
  /**
   * `/clear`: a new conversation, the current one left in the history.
   */
  onClear: () => void;
}

/**
 * The assistant's message box (#Q5088): Lore's one chat input, in place of
 * `AiChatComposer`, through `AiChatPanel`'s `renderComposer`. Enter sends,
 * the round button stops a running turn, the mic dictates where the browser
 * can, and `/clear` starts a new conversation. It has no attachments: the
 * assistant reads none.
 *
 * What is typed lives here, so a re-render of the panel never drops it.
 */
const AssistantComposer = (props: AssistantComposerProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [value, setValue] = useState("");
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

  const send = () => {
    const message = value.trim();
    if (!message || props.busy || waiting) return;
    dictation.abort();
    setValue("");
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
        canSend={!props.busy && !waiting && value.trim().length > 0}
        busy={props.busy}
        onStop={props.onStop}
        sendLabel={tr("chatInput.send")}
        dictation={dictation}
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
          send: "assistant-composer-send",
          stop: "assistant-composer-stop",
          commands: "assistant-composer-commands",
        }}
      />
    </div>
  );
};

export default AssistantComposer;
