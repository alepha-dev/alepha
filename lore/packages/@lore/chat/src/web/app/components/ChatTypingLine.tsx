import { useI18n } from "alepha/react/i18n";

export interface ChatTypingLineProps {
  /**
   * Who is typing, the reader left out; nobody leaves the line empty.
   */
  names: string[];
}

/**
 * What stands for the name while the sentence is split around it.
 */
const NAME = "\u0000";

/**
 * Who is typing (#Q6125), between the messages and the box: three dots in the
 * avatars' column, then the words in line with the messages'. The line keeps
 * its height when empty, so nothing moves as somebody starts or stops.
 */
const ChatTypingLine = (props: ChatTypingLineProps) => {
  const { tr } = useI18n();
  const count = props.names.length;
  const [before, after] = tr("chat.room.typing.one", { args: [NAME] }).split(
    NAME,
  );

  return (
    <div
      className="text-muted-foreground flex h-6 shrink-0 items-center gap-x-2.5 px-3.5 text-xs"
      data-testid="chat-typing-line"
    >
      <span
        aria-hidden="true"
        className="flex w-[34px] shrink-0 items-center justify-center gap-1"
      >
        {count > 0 &&
          [0, 200, 400].map((delay) => (
            <span
              key={delay}
              data-testid="chat-typing-dot"
              className="size-1.5 animate-[loreTypingDot_1.2s_ease-in-out_infinite] rounded-full bg-current motion-reduce:animate-none"
              style={{ animationDelay: `${delay}ms` }}
            />
          ))}
      </span>
      <span
        aria-live="polite"
        className="min-w-0 truncate"
        data-testid="chat-typing"
      >
        {count === 1 ? (
          <>
            {before}
            <strong className="text-foreground font-semibold">
              {props.names[0]}
            </strong>
            {after}
          </>
        ) : count > 1 ? (
          tr("chat.room.typing.many", { args: [String(count)] })
        ) : null}
      </span>
    </div>
  );
};

export default ChatTypingLine;
