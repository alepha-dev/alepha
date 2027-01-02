import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { outsideProtected } from "../../schemas/commentReferences.ts";
import { matchMentions } from "../../schemas/mentions.ts";
import { comments } from "../entities/comments.ts";
import { BestEffort } from "./BestEffort.ts";
import { BotSignatures } from "./BotSignatures.ts";
import { MentionEvents } from "./MentionEvents.ts";
import { ProjectRoster, type ProjectRosterEntry } from "./ProjectRoster.ts";

/**
 * What a mention points at, resolved by the caller.
 */
export interface MentionSubject {
  projectId: number;
  projectTitle: string;
  /**
   * The typed reference, already formatted: `#Q402`, `#P120`. Built through
   * `formatReference`, never by hand. A subject with no typed reference
   * names itself in plain words: an error is `Error 42`.
   */
  reference: string;
  /**
   * The quest's or feedback item's own title, for the second line.
   *
   * ⚠️ Never text the subject did not write itself. An error's `name` and
   * `message` come from an application's runtime, open to anyone who reaches
   * it: an error's title here is its kind ("browser error"), or that text
   * would ride into a member's inbox and e-mail unread and untrusted.
   */
  title: string;
  /**
   * Where the message goes, relative to the app root.
   */
  href: string;
}

/**
 * Turns `@name` in a comment into a `mention` event for each member named
 * (#Q4802): the member is told through their own subscription to it, the
 * in-app row they got on joining, or not at all. Nothing is pushed here.
 *
 * Its own service because every thread needs it - a quest's, a feedback
 * item's, a persona's, a use case's and an error's - and the rules below are
 * the kind discovered by annoyance rather than by review, so they belong in
 * one place. In core since #E185: Ship's error thread may not import Plan,
 * and this builds on nothing but core's roster and inbox.
 *
 * ## The rules, and why each one exists
 *
 * - **Never ping the author of text a person typed.** Mentioning yourself
 *   is a note to self. The author is dropped from the roster before
 *   matching, so it cannot be reintroduced by a later change to the matcher.
 * - **Do ping the author of text an agent wrote** (`agent`, #Q2348). Over MCP
 *   the session user IS the API key's owner, so `authorId` names the account
 *   and not the writer: under the rule above an agent could reach everybody
 *   except the one person it works for. The caller has to say so explicitly,
 *   so a caller that forgets the flag cannot start pinging people about their
 *   own typing, and the message names the agent rather than the owner. A
 *   bot is named by its signature (#E251), whatever name it gave itself;
 *   that changes who the message says wrote, never who it reaches.
 * - **One message per person per comment.** `@fabrice` three times in one
 *   body is one message; the matcher already dedupes.
 * - **Only project members.** The roster IS the member list, so an unknown
 *   handle matches nothing. A mention is not a way to reach somebody outside
 *   the project.
 * - **On edit, only the newly added handles.** Fixing a typo elsewhere in
 *   the body must not re-ping everyone, so the edit path diffs against the
 *   previous body rather than repeating the create path.
 *
 * ## ⚠️ A body with no `@` reads no roster at all
 *
 * The roster is a `members ⋈ users` join, and the great majority of comments
 * - MCP ones especially - contain no mention. One `String.includes` keeps
 * that join off the hot path of every comment in the app.
 *
 * ## Membership is checked twice
 *
 * At match time (the roster), and again at delivery: the event's delivery
 * job asks `ProjectRecipients`, so somebody who left the project in between
 * is told nothing.
 */
export class MentionNotifier {
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly events = $inject(MentionEvents);
  protected readonly signatures = $inject(BotSignatures);
  protected readonly comments = $repository(comments);

  /**
   * Ping everybody newly named in `body`, and nobody else.
   *
   * Never throws: a comment that saved must not fail because a message could
   * not be queued. Nor does it stop when the writer leaves: the comment is
   * there, so the people it names are told (#Q6942).
   *
   * Returns the user ids it recorded a mention for. Empty on the cheap gate
   * and on failure.
   */
  public async notify(options: {
    subject: MentionSubject;
    authorId: string;
    /**
     * The comment `body` is of: its extract is cleared when that comment is
     * deleted.
     */
    commentId: number;
    body: string;
    /**
     * The body before an edit. Absent on create, which is what makes every
     * matched handle new.
     */
    previousBody?: string;
    /**
     * Set when a machine wrote `body`: an agent over MCP, writing as the key's
     * owner. Only then does a self-mention reach the author, and the message
     * names `client` (the agent's self-reported name) instead of the owner.
     *
     * ⚠️ Absent means a person typed it, and that is the default on purpose:
     * an edit is always typed by a person (there is no MCP edit tool), so the
     * edit path never passes this, even on a comment an agent wrote.
     */
    agent?: { client?: string };
  }): Promise<string[]> {
    return this.bestEffort.finish(() => this.deliver(options));
  }

  /**
   * The work of {@link notify}.
   */
  protected async deliver(
    options: Parameters<MentionNotifier["notify"]>[0],
  ): Promise<string[]> {
    try {
      // The cheap gate, before any query. See the class docstring.
      if (!options.body.includes("@")) return [];

      const roster = await this.roster.of(options.subject.projectId);
      const author = roster.find((it) => it.userId === options.authorId);
      // A person's own name is dropped here rather than after matching, so
      // it cannot be reintroduced by a later change to the matcher. An agent
      // writing as that person keeps it: see the class docstring.
      const recipients = roster.filter(
        (it) => options.agent || it.userId !== options.authorId,
      );
      if (recipients.length === 0) return [];

      const now = this.mentioned(options.body, recipients);
      const before = options.previousBody
        ? this.mentioned(options.previousBody, recipients)
        : [];
      const added = now.filter(
        (it) => !before.some((was) => was.userId === it.userId),
      );

      if (added.length === 0) return [];

      const bot = await this.signatures.resolveOne(
        options.subject.projectId,
        undefined,
        await this.signatures.current(),
      );
      const writer =
        bot || options.agent
          ? { agent: true, name: bot?.name ?? options.agent?.client ?? "" }
          : { agent: false, name: author?.label || "Someone" };
      for (const recipient of added) {
        await this.emit(
          options.subject,
          options.authorId,
          writer,
          recipient,
          options.commentId,
          options.body,
        );
      }
      // Deleted while this was recording: `forget` ran before the last of it.
      const comment = await this.comments.findOne({
        where: { id: { eq: options.commentId } },
      });
      if (!comment) {
        await this.events.forget([
          MentionEvents.commentSource(options.commentId),
        ]);
      }

      return added.map((it) => it.userId);
    } catch (error) {
      this.bestEffort.report(
        "Failed to deliver mentions for a comment",
        error,
        {
          projectId: options.subject.projectId,
          reference: options.subject.reference,
        },
      );
      return [];
    }
  }

  /**
   * Everybody named in one body.
   *
   * ⚠️ `outsideProtected` is not optional. It holds out fenced blocks,
   * inline code spans, existing `[[...]]` and markdown link targets, which
   * is the same set the renderer holds out - so a comment explaining an
   * `@decorator` in a code span links nobody and pings nobody.
   */
  protected mentioned(
    body: string,
    recipients: ProjectRosterEntry[],
  ): ProjectRosterEntry[] {
    const found: ProjectRosterEntry[] = [];
    outsideProtected(body, (segment) => {
      for (const member of matchMentions(segment, recipients)) {
        if (!found.includes(member)) found.push(member);
      }
      return segment;
    });
    return found;
  }

  /**
   * `writer` is who the message says wrote the text: the author's name, or
   * for an agent its self-reported name, empty when it gave none. The
   * event's message words an unnamed agent.
   */
  protected async emit(
    subject: MentionSubject,
    authorId: string,
    writer: { agent: boolean; name: string },
    recipient: ProjectRosterEntry,
    commentId: number,
    body: string,
  ): Promise<void> {
    await this.events.emit({
      projectId: subject.projectId,
      projectTitle: subject.projectTitle,
      memberId: recipient.userId,
      authorId,
      authorName: writer.name,
      agent: writer.agent,
      reference: subject.reference,
      title: subject.title,
      href: subject.href,
      excerpt: this.excerpt(body),
      source: MentionEvents.commentSource(commentId),
    });
  }

  /**
   * A short plain-text lead-in for the message.
   *
   * Truncated rather than rendered: an email escapes it, and a mail client
   * is not the place to discover that a comment was four screens of
   * markdown.
   */
  protected excerpt(body: string, max = 280): string {
    const flat = body.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  }
}
