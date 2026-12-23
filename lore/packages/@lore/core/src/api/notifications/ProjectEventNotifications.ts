import { $inject } from "alepha";
import { $notification } from "alepha/api/notifications";

import { projectEventNotificationSchema } from "../schemas/projectEventNotificationSchema.ts";
import { LoreEmail } from "./email/LoreEmail.ts";
import { ProjectEventEmail } from "./email/ProjectEventEmail.tsx";
import { LoreInboxNotifications } from "./LoreInboxNotifications.ts";
import { PushUnreadCount } from "./PushUnreadCount.ts";

/**
 * What a subscribed member receives when a project event happens (#Q3890):
 * the event's fixed message, one line in the inbox, a subject and a body
 * with the link by email. One template per channel, because a push cannot
 * select a template's channels. The member's own preferences (email off, a
 * muted category) still apply: the category is `notifications`.
 */
export class ProjectEventNotifications {
  public readonly lang = $inject(LoreInboxNotifications).lang;
  protected readonly emails = $inject(LoreEmail);
  protected readonly unread = $inject(PushUnreadCount);

  public readonly inbox = $notification({
    name: "lore:project-event:inbox",
    category: "notifications",
    description: "A project event you are notified of.",
    schema: projectEventNotificationSchema,
    inbox: {
      title: (it) => it.title,
      body: (it) => it.text,
      href: (it) => it.href,
      scope: (it) => it.scope,
      scopeLabel: (it) => it.projectTitle,
      source: (it) => it.source ?? "",
    },
  });

  public readonly email = $notification({
    name: "lore:project-event:email",
    category: "notifications",
    description: "A project event you are notified of.",
    schema: projectEventNotificationSchema,
    email: {
      subject: (it) => `${it.projectTitle}: ${it.title}`,
      body: this.emails.render(ProjectEventEmail),
      text: (it) =>
        [
          it.text,
          "",
          `Open in Lore: ${it.url}`,
          "",
          `You are notified of this in ${it.projectTitle}'s notification settings.`,
          ...(it.manageUrl ? [`Manage notifications: ${it.manageUrl}`] : []),
          ...(it.unsubscribeUrl ? [`Unsubscribe: ${it.unsubscribeUrl}`] : []),
        ].join("\n"),
    },
  });

  /**
   * The same line as a push, on each phone the member signed in on. A member
   * with none receives nothing, and nothing fails.
   */
  public readonly push = $notification({
    name: "lore:project-event:push",
    category: "notifications",
    description: "A project event you are notified of.",
    schema: projectEventNotificationSchema,
    push: {
      title: (it) => `${it.projectTitle}: ${it.title}`,
      body: (it) => it.text,
      href: (it) => it.href,
      badge: (it, { userId }) => this.unread.of(userId, it.inboxAt),
    },
  });

  /**
   * A project's Discord channel (#Q3891): compact, bold title, the text, the
   * link. The destination is the channel the subscription names, unsealed
   * at send time by `LoreDiscordNotificationChannel`; mentions are off.
   */
  public readonly discord = $notification({
    name: "lore:project-event:discord",
    category: "notifications",
    description: "A project event posted to a Discord channel.",
    schema: projectEventNotificationSchema,
    discord: {
      message: (it) => `**${it.title}**\n${it.text}\n<${it.url}>`,
    },
  });
}
