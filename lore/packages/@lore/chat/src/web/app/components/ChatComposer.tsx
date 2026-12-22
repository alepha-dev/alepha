import {
  BotAvatar,
  ChatInput,
  type ChatInputCommand,
  DiscussionAttachments,
  useChatInputDictation,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

import type {
  ChatMessageResource,
  ChatRoomResource,
} from "../../../schemas/index.ts";
import ChatReplyBar from "./ChatReplyBar.tsx";

/**
 * Who the `@` popup offers: a member who can see the room, or an agent.
 */
export interface ChatMentionCandidate {
  /**
   * What is inserted after the `@`, and what the server resolves.
   */
  handle: string;
  /**
   * The display name shown beside the handle.
   */
  label: string;
  agent?: boolean;
  /**
   * The agent's pixel sprite (#Q5811).
   */
  sprite?: string;
  builtin?: boolean;
}

/**
 * A file uploaded for the next message, before it is sent.
 */
export interface ChatPendingFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

/**
 * The reply being written (#Q5991): the message it answers, and whether it
 * pings who wrote it, absent when there is nobody to ping.
 */
export interface ChatReplyDraft {
  message: ChatMessageResource;
  ping?: boolean;
  /**
   * Which press of Reply opened it: each takes the focus to the text once.
   */
  press: number;
}

export interface ChatComposerProps {
  room: ChatRoomResource;
  /**
   * When the room is a direct message (#Q5589), the other member's display
   * name so the placeholder reads "Message <name>" instead of "Message #dm-...".
   */
  directName?: string;
  candidates: ChatMentionCandidate[];
  /**
   * Resolves `true` when the message was sent. The composer empties at
   * once and gets its text and files back when this resolves `false`.
   * `key` names the message across its retries (#Q5199): a resend of the
   * words a failed send gave back carries the same key, so a request that
   * did reach the server is not stored twice.
   */
  onSend: (
    body: string,
    files: ChatPendingFile[],
    key: string,
    reply?: ChatReplyDraft,
  ) => Promise<boolean>;
  /**
   * The next message replies to this one, written by `replyAuthor`.
   */
  reply?: ChatReplyDraft;
  replyAuthor?: string;
  /**
   * The switch was turned, the reply was sent or cancelled, or a failed send
   * gives it back.
   */
  onReplyChange?: (reply: ChatReplyDraft | undefined) => void;
  /**
   * Uploads one file for the next message; `undefined` when it failed (the
   * toast says why).
   */
  onUpload: (file: File) => Promise<ChatPendingFile | undefined>;
  /**
   * Called on every keystroke that changes the text; the page decides how
   * often to tell the room.
   */
  onTyping?: () => void;
  /**
   * The handles a sent message draws as a pill (every member, and the
   * agents), so the composer marks the same ones as they are typed
   * (#Q4867). Defaults to the popup's candidates.
   */
  mentionHandles?: string[];
  /**
   * What `/` offers (#Q5088). A shared room offers none: nothing there
   * clears the room for everybody, so `/clear` is the assistant's alone.
   */
  commands?: ChatInputCommand[];
}

/**
 * The Chat page's composer (#E161, #Q3929, #Q3937), on Lore's one chat
 * input (#Q5088): Enter sends and Shift+Enter breaks the line, `@` opens
 * the members who can see the room, agents first, and `+`, a paste or a
 * drop attach files to the next message. The mic dictates where the
 * browser can.
 */
const ChatComposer = (props: ChatComposerProps) => {
  const { tr } = useI18n();
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<ChatPendingFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const current = useRef(value);
  current.current = value;
  // The message a failed send gave back, with the key it was sent under
  // (#Q5199): sent again unchanged, it is the same message. Edited or
  // cleared, it is a new one, and takes a new key.
  const retry = useRef<
    { key: string; text: string; fileIds: string; reply: string } | undefined
  >(undefined);
  const dictation = useChatInputDictation(() => current.current, setValue);

  /**
   * Picked, pasted or dropped: each file is uploaded now, sent with the
   * next message.
   */
  const attach = async (files: File[]) => {
    for (const file of files) {
      setUploading((count) => count + 1);
      const uploaded = await props.onUpload(file);
      setUploading((count) => count - 1);
      if (uploaded) setPending((held) => [...held, uploaded]);
    }
  };

  // Reply was pressed: the next words are the answer.
  const form = useRef<HTMLFormElement>(null);
  const press = props.reply?.press;
  const focused = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (press === undefined || press === focused.current) return;
    focused.current = press;
    form.current?.querySelector("textarea")?.focus();
  }, [press]);

  // Empty on Enter, not when the server answers (#Q4112): the page shows
  // the message as pending meanwhile. A failed send gives the words and
  // files back, unless the member has started the next message.
  const send = async () => {
    const body = value.trim();
    if ((!body && pending.length === 0) || uploading > 0) return;
    const text = value;
    const files = pending;
    const fileIds = files.map((file) => file.id).join(",");
    const reply = props.reply;
    const replyId = reply ? `${reply.message.id}:${reply.ping}` : "";
    const key =
      retry.current &&
      retry.current.text === text &&
      retry.current.fileIds === fileIds &&
      retry.current.reply === replyId
        ? retry.current.key
        : crypto.randomUUID();
    retry.current = undefined;
    dictation.abort();
    setValue("");
    setPending([]);
    if (reply) props.onReplyChange?.(undefined);
    const sent = await props.onSend(body, files, key, reply);
    // Given back only to an empty composer: a member who started the next
    // message keeps it, and the failed one is theirs to send again.
    if (!sent && !current.current) {
      retry.current = { key, text, fileIds, reply: replyId };
      setValue(text);
      props.onReplyChange?.(reply);
      setPending((now) => (now.length ? now : files));
    }
  };

  /**
   * The text changed by hand: a message given back and now edited is a new
   * one.
   */
  const change = (next: string) => {
    if (retry.current && next !== retry.current.text) {
      retry.current = undefined;
    }
    setValue(next);
  };

  return (
    <form
      ref={form}
      className="relative flex flex-col px-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <ChatInput
        value={value}
        onValueChange={(next) => {
          change(next);
          if (next.trim()) props.onTyping?.();
        }}
        label={tr("chat.composer.label")}
        placeholder={
          props.directName
            ? tr("chat.composer.placeholderDirect", {
                args: [props.directName],
              })
            : tr("chat.composer.placeholder", {
                args: [props.room.name],
              })
        }
        onSend={() => void send()}
        // An open popup takes its Escape first.
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !props.reply) return;
          event.preventDefault();
          event.stopPropagation();
          props.onReplyChange?.(undefined);
        }}
        // Sending is optimistic (the box empties on Enter), so it never
        // spins; it waits, disabled, while an attachment still uploads.
        canSend={
          uploading === 0 && (value.trim().length > 0 || pending.length > 0)
        }
        sendLabel={tr("chat.composer.send")}
        attachments={
          <>
            {props.reply && (
              <ChatReplyBar
                author={props.replyAuthor ?? ""}
                ping={props.reply.ping}
                onPing={(ping) =>
                  props.onReplyChange?.({ ...props.reply!, ping })
                }
                onCancel={() => props.onReplyChange?.(undefined)}
              />
            )}
            {(pending.length > 0 || uploading > 0) && (
              // The files waiting for the next message, inside the box above
              // the text: the same tiles as a discussion's.
              <div
                className="px-3 pt-3"
                role="group"
                aria-label={tr("chat.composer.files")}
                data-testid="chat-pending-files"
              >
                <DiscussionAttachments
                  items={pending}
                  uploading={uploading}
                  onRemove={(id) =>
                    setPending((held) => held.filter((it) => it.id !== id))
                  }
                />
              </div>
            )}
          </>
        }
        onFiles={(files) => void attach(files)}
        addLabel={tr("chat.composer.more")}
        attachLabel={tr("chat.composer.attach")}
        dictation={dictation}
        mentions={{
          label: tr("chat.composer.mentions"),
          candidates: props.candidates.map((candidate) => ({
            // A bot is written by its name (#Q5857), `@Lander`: a mention
            // matches in any case.
            handle: candidate.agent ? candidate.label : candidate.handle,
            label: candidate.label,
            first: !!candidate.agent,
            ...(candidate.agent
              ? {
                  icon: (
                    <BotAvatar
                      name={candidate.label}
                      sprite={candidate.sprite}
                      builtin={candidate.builtin ? candidate.handle : undefined}
                      className="size-4 rounded-[4px]"
                    />
                  ),
                }
              : {}),
          })),
          handles:
            props.mentionHandles ?? props.candidates.map((it) => it.handle),
          hint: (option) =>
            props.candidates.find(
              (it) => it.handle === option.handle.toLowerCase(),
            )?.builtin
              ? tr("chat.composer.agentHint")
              : undefined,
        }}
        {...(props.commands ? { commands: props.commands } : {})}
        testIds={{
          input: "chat-composer",
          add: "chat-composer-more",
          fileInput: "chat-file-input",
          mentions: "chat-mention-popup",
          dictate: "chat-composer-dictate",
          send: "chat-composer-send",
        }}
      />
    </form>
  );
};

export default ChatComposer;
