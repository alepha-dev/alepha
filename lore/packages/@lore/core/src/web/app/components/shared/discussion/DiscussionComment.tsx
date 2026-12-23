import { Badge, TimeAgo } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Bot, MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

import type { SignedBot } from "../../../../../api/schemas/signedBotSchema.ts";
import BotAvatar from "../BotAvatar.tsx";
import { ProjectAuthor } from "../ProjectAuthor.tsx";
import ReportButton from "../report/ReportButton.tsx";
import type { ProjectUser } from "../useProjectUsers.ts";

export interface DiscussionCommentProps {
  /**
   * Who wrote it, already resolved to a name (or the tombstone for a
   * deleted account).
   */
  author: string;
  /**
   * Resolved project member for the comment author (#Q5616): when present,
   * clicking the author name opens the standard user profile card.
   */
  user?: ProjectUser;
  /**
   * Set when an agent wrote it over MCP. `title` is the client's name, shown
   * on hover.
   */
  agent?: { title?: string };
  /**
   * The bot that wrote it with the author's rights (#E251): its sprite stands
   * in the gutter and its name in the author's place, over `agent`.
   */
  bot?: SignedBot;
  at: string | Date;
  edited?: boolean;
  /**
   * Controls at the end of the header line, after the time: a delete.
   */
  actions?: ReactNode;
  /**
   * The comment's id, when the reader may report it: somebody else's words,
   * or a bot's.
   */
  reportId?: number;
  /**
   * The body, inside the bordered box. Absent for a comment that is only
   * attachments, which then shows no empty box.
   */
  children?: ReactNode;
  /**
   * Under the body: a comment's attachments.
   */
  footer?: ReactNode;
  /**
   * `data-testid` of the row, for a feed whose specs tell its comments from
   * its events.
   */
  testId?: string;
}

/**
 * One comment in a discussion feed, shared by a quest's, a feedback item's
 * and an error's (in core since #E185, so Ship can draw one): a glyph in the gutter, the header line ("X commented", the agent
 * badge, the time), then the body in a box underneath, which on a phone also
 * takes the gutter's width.
 *
 * The body is the caller's, because the two differ in what they may render:
 * a quest comment is Markdown, and a feedback reporter's words stay plain
 * text (see `FeedbackThreadBody`).
 */
const DiscussionComment = (props: DiscussionCommentProps) => {
  const { tr } = useI18n();

  return (
    <li
      className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 gap-y-2 py-3"
      data-testid={props.testId}
    >
      {/* The same bordered circle every event uses, carrying a chat glyph.
          A comment is an entry in the feed like any other, so the gutter
          keeps one shape: an avatar there made comments the only rows with
          a face, at a size that broke the column's rhythm. Who wrote it is
          already the first thing on the line beside it. A bot is the one
          exception: its sprite says which bot at a glance. */}
      {props.bot ? (
        <BotAvatar
          name={props.bot.name}
          sprite={props.bot.sprite}
          className="size-7 shrink-0"
        />
      ) : (
        <span className="border-border text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-full border">
          {props.agent ? (
            <Bot className="size-3.5" />
          ) : (
            <MessageSquare className="size-3.5" />
          )}
        </span>
      )}
      {/* `min-h-7` matches the circle so the header line is centred on it
            rather than sitting on its text baseline. */}
      <div className="flex min-h-7 items-center gap-2 text-sm">
        <span className="min-w-0 truncate">
          <ProjectAuthor
            name={props.author}
            user={props.user}
            bot={props.bot}
            className={
              props.user || props.bot
                ? "font-medium hover:underline"
                : "font-medium"
            }
          />{" "}
          <span className="text-muted-foreground">
            {tr("quest.discussion.commented")}
          </span>
        </span>
        {/* Next to the name, not in place of it: the account really did
              post this, and saying otherwise would hide who to ask about
              it. The badge answers the different question of whether a
              person chose those words. A bot has its own name on the line,
              and its card names the account. */}
        {props.bot && (
          <Badge variant="secondary" className="text-muted-foreground shrink-0">
            {tr("bot.author.tag")}
          </Badge>
        )}
        {props.agent && !props.bot && (
          <Badge
            variant="secondary"
            className="text-muted-foreground shrink-0"
            title={props.agent.title ?? tr("quest.discussion.agent.hint")}
          >
            {tr("quest.discussion.agent")}
          </Badge>
        )}
        <span className="text-muted-foreground ml-auto shrink-0 text-xs">
          {props.edited && (
            <span className="mr-1 italic">{tr("quest.discussion.edited")}</span>
          )}
          <TimeAgo value={props.at} />
        </span>
        {props.reportId !== undefined && (
          <ReportButton
            kind="comment"
            id={String(props.reportId)}
            size="icon-xs"
            className="text-muted-foreground hover:text-foreground shrink-0"
          />
        )}
        {props.actions}
      </div>
      <div className="col-span-2 flex min-w-0 flex-col gap-2 empty:hidden md:col-span-1 md:col-start-2">
        {props.children && (
          <div className="border-border bg-muted/40 rounded-md border px-3 py-2.5 wrap-anywhere md:px-4 md:py-3">
            {props.children}
          </div>
        )}
        {props.footer}
      </div>
    </li>
  );
};

export default DiscussionComment;
