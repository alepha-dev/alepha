import { LoreEmail, LoreInboxNotifications } from "@lore/core/api";
import { $inject } from "alepha";
import { $notification } from "alepha/api/notifications";

import { questReminderNotificationSchema } from "../schemas/questReminderNotificationSchema.ts";
import { QuestReminderEmail } from "./email/QuestReminderEmail.tsx";

/**
 * A quest reminder, told to the quest's assignee directly (#Q3893), like
 * every personal notification: in the inbox, and by email unless their
 * settings say otherwise (category `tasks`).
 */
export class QuestReminderNotifications {
  public readonly lang = $inject(LoreInboxNotifications).lang;
  protected readonly emails = $inject(LoreEmail);

  public readonly inbox = $notification({
    name: "lore:quest:reminder-inbox",
    category: "tasks",
    description: "A reminder of a quest you hold.",
    schema: questReminderNotificationSchema,
    inbox: {
      title: (it) => `Reminder: ${it.reference} ${it.title}`,
      body: () => "This quest is still yours and still open.",
      href: (it) => it.href,
      scope: (it) => it.scope,
      scopeLabel: (it) => it.projectTitle,
    },
  });

  public readonly email = $notification({
    name: "lore:quest:reminder-email",
    category: "tasks",
    description: "A reminder of a quest you hold.",
    schema: questReminderNotificationSchema,
    email: {
      subject: (it) => `Reminder: ${it.reference} ${it.title}`,
      body: this.emails.render(QuestReminderEmail),
      text: (it) => {
        const baseUrl = this.emails.baseUrl();
        return [
          `${it.reference} ${it.title} is still yours and still open, in ${it.projectTitle}.`,
          "",
          `Open quest in Lore: ${it.url}`,
          "",
          "You receive this reminder because you set one on this quest.",
          ...(baseUrl
            ? [`Manage notifications: ${baseUrl}/?account=notifications`]
            : []),
          ...(it.unsubscribeUrl ? [`Unsubscribe: ${it.unsubscribeUrl}`] : []),
        ].join("\n");
      },
    },
  });
}
