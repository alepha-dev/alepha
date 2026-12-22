import {
  InboxFeedNotifications,
  LoreEmail,
  LoreInboxNotifications,
  PushUnreadCount,
} from "@lore/core/api";
import { projectEventNotificationSchema } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $notification } from "alepha/api/notifications";

import { JobPingEmail } from "./email/JobPingEmail.tsx";

/**
 * What a member who asked to be told of one job's end receives (#Q5897):
 * the event's own message, in the inbox with a chime, by email, on their
 * phones, or several.
 * Templates of their own, since these say why they came (somebody asked,
 * once) and, alone among inbox messages, they ring.
 */
export class JobPingNotifications {
  public static readonly INBOX = "lore:job-ping:inbox";

  /**
   * Why the member receives it.
   */
  public static readonly WHY =
    "You asked to be notified when this job was done. It is said once.";

  public readonly lang = $inject(LoreInboxNotifications).lang;
  protected readonly emails = $inject(LoreEmail);
  protected readonly unread = $inject(PushUnreadCount);
  protected readonly feed = $inject(InboxFeedNotifications);

  constructor() {
    this.feed.chimeOn(JobPingNotifications.INBOX);
  }

  public readonly inbox = $notification({
    name: JobPingNotifications.INBOX,
    category: "notifications",
    description: "The end of a job you asked to be notified of.",
    schema: projectEventNotificationSchema,
    inbox: {
      title: (it) => it.title,
      body: (it) => it.text,
      href: (it) => it.href,
      scope: (it) => it.scope,
      scopeLabel: (it) => it.projectTitle,
    },
  });

  public readonly push = $notification({
    name: "lore:job-ping:push",
    category: "notifications",
    description: "The end of a job you asked to be notified of.",
    schema: projectEventNotificationSchema,
    push: {
      title: (it) => `${it.projectTitle}: ${it.title}`,
      body: (it) => it.text,
      href: (it) => it.href,
      badge: (it, { userId }) => this.unread.of(userId, it.inboxAt),
    },
  });

  public readonly email = $notification({
    name: "lore:job-ping:email",
    category: "notifications",
    description: "The end of a job you asked to be notified of.",
    schema: projectEventNotificationSchema,
    email: {
      subject: (it) => `${it.projectTitle}: ${it.title}`,
      body: this.emails.render(JobPingEmail),
      text: (it) =>
        [
          it.text,
          "",
          `Open in Lore: ${it.url}`,
          "",
          JobPingNotifications.WHY,
        ].join("\n"),
    },
  });
}
