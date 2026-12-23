import { $inject, z } from "alepha";
import { $notification } from "alepha/api/notifications";
import { $repository } from "alepha/orm";

import type { ContentReport } from "../entities/contentReports.ts";
import { users } from "../entities/users.ts";
import { LoreEmail } from "./email/LoreEmail.ts";
import { ReportEmail } from "./email/ReportEmail.tsx";
import { LoreInboxNotifications } from "./LoreInboxNotifications.ts";

const variables = z.object({
  reason: z.string(),
  place: z.string(),
  projectTitle: z.string(),
  href: z.string(),
  url: z.string(),
});

/**
 * Tells the instance's admins that something was reported (#Q6165): in the
 * header bell and by email, one template per channel.
 *
 * ⚠️ **Never the content**, nor who wrote or reported it: a mailbox and a
 * lock screen are not where a reported message belongs. The link is.
 *
 * No `category`: it would list a switch in every member's settings for a
 * message only admins receive. "No email at all" still applies.
 */
export class ReportNotifications {
  protected readonly emails = $inject(LoreEmail);
  protected readonly inbox = $inject(LoreInboxNotifications);
  protected readonly users = $repository(users);

  public readonly reportInbox = $notification({
    name: "lore:report:inbox",
    description: "Filed in an admin's header bell when content is reported.",
    schema: variables,
    inbox: {
      title: (it) => `Content reported: ${it.reason}`,
      body: (it) => `${it.place}, in ${it.projectTitle}`,
      href: (it) => it.href,
      scope: () => "instance:reports",
      scopeLabel: () => "Reports",
    },
    translations: {
      fr: {
        inbox: {
          title: (it) => `Contenu signalé : ${it.reason}`,
          body: (it) => `${it.place}, dans ${it.projectTitle}`,
          href: (it) => it.href,
          scope: () => "instance:reports",
          scopeLabel: () => "Signalements",
        },
      },
    },
  });

  public readonly reportEmail = $notification({
    name: "lore:report:email",
    description: "Email sent to every admin when content is reported.",
    schema: variables,
    email: {
      subject: (it) => `Content reported: ${it.reason}`,
      body: this.emails.render(ReportEmail),
      text: (it) =>
        [
          `A member reported something written in ${it.projectTitle}.`,
          "",
          `Where: ${it.place}`,
          `Reason: ${it.reason}`,
          "",
          `Review the report: ${it.url}`,
        ].join("\n"),
    },
  });

  /**
   * One message per admin and channel. An account is told whatever project
   * the content is in: moderation is the instance's.
   */
  public async notify(
    report: ContentReport,
    projectTitle: string,
  ): Promise<void> {
    const admins = await this.users.findMany({
      where: {
        roles: { arrayContains: ["admin"] },
        enabled: { eq: true },
      },
      columns: ["id", "email"],
    });
    const href = "/admin/reports";
    const content = {
      reason: report.reason,
      place: report.place,
      projectTitle,
      href,
      url: `${this.emails.baseUrl()}${href}`,
    };
    for (const admin of admins) {
      await this.reportInbox.push({
        contact: `lore-user:${admin.id}`,
        lang: this.inbox.lang,
        variables: content,
      });
      if (admin.email) {
        await this.reportEmail.push({
          contact: admin.email,
          lang: this.inbox.lang,
          variables: content,
        });
      }
    }
  }
}
