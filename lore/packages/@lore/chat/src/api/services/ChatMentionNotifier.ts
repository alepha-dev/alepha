import { MentionEvents, ProjectRoster } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { NotificationInboxService } from "alepha/api/notifications";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";
import { ChatRoomService } from "./ChatRoomService.ts";

/**
 * A mention in a room reaches the member who is away (#E161, #Q3931): a
 * `mention` event (#Q4802), told through the member's own subscription to
 * it (in-app by default, by email when they added it), never pushed here.
 *
 * The event is personal: only the named member's own row delivers it, never
 * a channel, a listener or `event_list`, so a private room's text does not
 * leave the room. A mention only ever names someone who can see the room
 * (`ChatMentionParser` resolves against the room's audience).
 *
 * - **Not to the reader in the room.** Sent after {@link GRACE_MS}: a member
 *   who has the room open has read past the message by then (the page marks
 *   it read as it arrives), and is skipped.
 * - **Not from a muted room.**
 * - **Once per message.** An edit passes only the members it newly names.
 * - **Not a deleted message.** Its extract goes with it (#Q6194): nothing is
 *   sent of one deleted during the grace, and {@link forget} clears what was.
 */
export class ChatMentionNotifier {
  /**
   * How long a member has to read a mention on the page before they are
   * notified of it.
   */
  public static readonly GRACE_MS = 5000;

  protected readonly log = $logger();
  protected readonly events = $inject(MentionEvents);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly rooms = $inject(ChatRoomService);
  protected readonly projects = $repository(projects);
  protected readonly messages = $repository(chatMessages);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly inbox = $inject(NotificationInboxService);
  protected readonly stopping = new AbortController();

  protected readonly onStop = $hook({
    on: "stop",
    priority: "first",
    handler: () => this.stopping.abort(),
  });

  public notify(
    room: ChatRoom,
    message: ChatMessage,
    authorId: string,
    mentioned: string[],
  ): void {
    const recipients = mentioned.filter((id) => id !== authorId);
    if (recipients.length === 0) return;
    this.background.defer(async () => {
      try {
        await this.dateTime.wait(this.grace(), {
          signal: this.stopping.signal,
        });
      } catch {
        // The app is stopping: a mention not yet sent is dropped rather
        // than holding the shutdown for the rest of its grace.
        return;
      }
      await this.send(room, message, authorId, recipients);
    });
  }

  /**
   * The wait before a notification; a spec shortens it.
   */
  protected grace(): number {
    return ChatMentionNotifier.GRACE_MS;
  }

  protected async send(
    room: ChatRoom,
    message: ChatMessage,
    authorId: string,
    recipients: string[],
  ): Promise<void> {
    if (await this.isDeleted(message.id)) return;
    const project = await this.projects.findById(room.projectId);
    if (!project) return;
    const roster = await this.roster.of(room.projectId);
    const author = roster.find((it) => it.userId === authorId);
    const href = this.hrefOf(project.slug, room);

    for (const userId of recipients) {
      const membership = await this.rooms.membershipOf(room.id, userId);
      if (membership?.notifyLevel === "muted") continue;
      if (
        membership?.lastReadMessageId &&
        membership.lastReadMessageId >= message.id
      ) {
        continue;
      }
      if (!roster.some((it) => it.userId === userId)) continue;
      try {
        const authorName = author?.label || author?.name || "";
        const isDirect = Boolean(room.directKey);
        await this.events.emit({
          projectId: room.projectId,
          projectTitle: project.title,
          memberId: userId,
          authorId,
          authorName,
          agent: false,
          reference: isDirect
            ? authorName || "Direct message"
            : `#${room.name}`,
          title: isDirect ? authorName || "Direct message" : room.name,
          href,
          excerpt: this.excerpt(message.body),
          source: this.sourceOf(message.id),
          deferred: true,
        });
      } catch (error) {
        this.log.warn("A chat mention was not notified", { userId, error });
      }
    }
    // Deleted while this was sending: `forget` ran before the last of it.
    if (await this.isDeleted(message.id)) await this.forget(message.id);
  }

  /**
   * Clear the extract of a deleted message from the mentions it caused.
   * Called before the message says it is deleted, and once it does.
   */
  public async forget(messageId: string): Promise<void> {
    await this.forgetAll([messageId]);
  }

  /**
   * {@link forget} for every message of a deleted room (#Q6212).
   */
  public async forgetAll(messageIds: readonly string[]): Promise<void> {
    await this.events.forget(messageIds.map((id) => this.sourceOf(id)));
  }

  protected sourceOf(messageId: string): string {
    return `chat-message:${messageId}`;
  }

  protected async isDeleted(messageId: string): Promise<boolean> {
    const message = await this.messages.findById(messageId);
    return !message || Boolean(message.deletedAt);
  }

  /**
   * A member who read the room has read its mentions of them (#Q4191): their
   * inbox items pointing at the room are marked read, so the dock's badge,
   * which counts them, drops with the room's own unread.
   */
  public async markRead(room: ChatRoom, userId: string): Promise<number> {
    const project = await this.projects.findById(room.projectId);
    if (!project) return 0;
    return this.inbox.markReadByHref(userId, this.hrefOf(project.slug, room), {
      scope: `project:${room.projectId}`,
    });
  }

  protected hrefOf(projectSlug: string | undefined, room: ChatRoom): string {
    return `/${projectSlug}/chat/${room.name}`;
  }

  protected excerpt(body: string, max = 280): string {
    const flat = body.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  }
}
