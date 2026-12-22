import { cn, UserAvatar } from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";

import type { CodeLogEntry } from "../../../../../../api/schemas/codeLogEntrySchema.ts";

export interface CodeAuthorProps {
  commit: Pick<CodeLogEntry, "authorName"> &
    Partial<Pick<CodeLogEntry, "member" | "bot">>;
  /**
   * Its size, `size-[18px]` by default.
   */
  className?: string;
}

/**
 * Who wrote a commit, as a picture: the bot's sprite, the member's avatar,
 * or the initials of the name git recorded. `codeAuthorName` says it.
 */
const CodeAuthor = (props: CodeAuthorProps) => {
  const { bot, member, authorName } = props.commit;
  const size = props.className ?? "size-[18px]";
  return (
    <span
      title={codeAuthorName(props.commit)}
      className="inline-flex shrink-0"
      data-bot={bot ? "" : undefined}
    >
      {bot ? (
        <BotAvatar name={bot.name} sprite={bot.sprite} className={size} />
      ) : (
        <UserAvatar
          user={{
            // Its colour: the same person's from one commit to the next.
            id: member?.userId ?? authorName,
            username: member?.username ?? authorName,
            picture: member?.picture,
          }}
          className={cn("text-[8px]", size)}
        />
      )}
    </span>
  );
};

export default CodeAuthor;

export const codeAuthorName = (commit: CodeAuthorProps["commit"]): string =>
  commit.bot?.name ?? commit.member?.username ?? commit.authorName;
