import { $hook, $inject, Alepha, z } from "alepha";
import {
  $notification,
  notificationInboxEntity,
  NotificationInboxRecipientProvider,
} from "alepha/api/notifications";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { projects } from "../entities/projects.ts";
import { BestEffort } from "../services/BestEffort.ts";
import { InvitationEmail } from "./email/InvitationEmail.tsx";
import { LoreEmail } from "./email/LoreEmail.ts";
import { LoreInboxNotifications } from "./LoreInboxNotifications.ts";

export class InvitationNotifications {
  protected readonly emails = $inject(LoreEmail);
  protected readonly inbox = $inject(LoreInboxNotifications);
  protected readonly recipients = $inject(NotificationInboxRecipientProvider);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly projects = $repository(projects);
  protected readonly inboxEntries = $repository(notificationInboxEntity);

  /**
   * The invitation mail. One link, and the link does the work.
   *
   * It used to carry no token and tell the recipient to go and create an
   * account first, then find the invitation in their profile inbox. That is
   * two manual steps in the best case, and in a realm with registration
   * closed the first of them is impossible - which made the switch unusable
   * rather than merely strict.
   *
   * The link now carries the invitation's own token (`#1655`). It lands on
   * the register page, which pre-fills the address, renders the form even
   * when the realm is closed, and sends somebody who already has an account
   * to sign in instead. So the same single link serves both cases, and the
   * profile inbox remains what it always was: where the invitation waits if
   * the link is never clicked.
   *
   * ⚠️ `acceptUrl` carries a secret. It is built here and nowhere else, it is
   * not logged, and it must never be put in a subject line, an analytics
   * event or a redirect that leaves the app.
   */
  public readonly invitationInvite = $notification({
    category: "tasks",
    description:
      "Email sent to the invited address when a project owner sends a new invitation. Carries a one-time link that lets the recipient join, whether or not they already have an account.",
    email: {
      subject: "You have been invited to a project",
      body: this.emails.render(InvitationEmail),
      text: (it) => {
        const days =
          it.expiresInDays === 1 ? "1 day" : `${it.expiresInDays} days`;
        return [
          `${it.inviterName} has invited you to join ${it.projectTitle} on Lore.`,
          "",
          `Accept invitation: ${it.acceptUrl}`,
          "",
          `This invitation is bound to ${it.invitedEmail}. If you already have a Lore account with that address, the link will take you to sign in.`,
          `This invitation expires in ${days}.`,
        ].join("\n");
      },
    },
    schema: z.object({
      projectTitle: z.string(),
      inviterName: z.string(),
      invitedEmail: z.string(),
      acceptUrl: z.string(),
      expiresInDays: z.number(),
    }),
  });

  /**
   * The same invitation in the header bell, for an address that has an account
   * (#Q2947).
   *
   * ⚠️ **A sibling, not an `inbox` block on {@link invitationInvite}.** One
   * template is one category, so one switch would mute the email and the bell
   * together. Its own category is what lets somebody mute the bell and keep the
   * mail, and the mail stays exactly what it was.
   *
   * ⚠️ **Never the token.** `acceptUrl` is the email's secret, and an inbox row
   * is stored and rendered. The bell links to the account's invitations page,
   * where the signed-in user accepts or declines.
   */
  public readonly invitationInbox = $notification({
    name: "lore:invitation:received",
    category: "invitations",
    description:
      "Filed in the header bell of an existing account when a project invites its address. Links to the account's invitations, never to the email's one-time link.",
    schema: z.object({
      projectTitle: z.text(),
      inviterName: z.text(),
      href: z.text(),
      scope: z.text(),
    }),
    inbox: {
      title: (it) => `Invitation to join ${it.projectTitle}`,
      body: (it) => `${it.inviterName} invited you to ${it.projectTitle}`,
      href: (it) => it.href,
      scope: (it) => it.scope,
      scopeLabel: (it) => it.projectTitle,
    },
    translations: {
      fr: {
        inbox: {
          title: (it) => `Invitation à rejoindre ${it.projectTitle}`,
          body: (it) => `${it.inviterName} vous invite à ${it.projectTitle}`,
          href: (it) => it.href,
          scope: (it) => it.scope,
          scopeLabel: (it) => it.projectTitle,
        },
      },
    },
  });

  protected onInvitationCreated = $hook({
    on: "organization:invitation:created",
    handler: async ({ invitation, inviter, token }) => {
      try {
        const project = await this.projects.findOne({
          where: { organizationId: { eq: invitation.organizationId } },
        });
        if (!project) {
          this.log.warn("Skipping invitation email — project not found", {
            invitationId: invitation.id,
            organizationId: invitation.organizationId,
          });
          return;
        }

        const expiresAt = new Date(invitation.expiresAt).getTime();
        const createdAt = new Date(invitation.createdAt).getTime();
        const expiresInDays = Math.max(
          1,
          Math.round((expiresAt - createdAt) / (1000 * 60 * 60 * 24)),
        );

        const baseUrl = this.alepha.env.PUBLIC_URL ?? "";
        // The register page reads `?invitation=`; see `AuthRegisterPage`.
        // `encodeURIComponent` because the token is `<uuid>.<uuid>` and a
        // future format change must not be able to smuggle a `&` into the
        // query string.
        const acceptUrl = `${baseUrl}/auth/register?invitation=${encodeURIComponent(token)}`;

        const inviterName = inviter.email
          ? inviter.email.includes("@")
            ? inviter.email.slice(0, inviter.email.indexOf("@"))
            : inviter.email
          : "A project owner";

        await this.invitationInvite.push({
          contact: invitation.email,
          variables: {
            projectTitle: project.title,
            inviterName,
            invitedEmail: invitation.email,
            acceptUrl,
            expiresInDays,
          },
        });

        // After the email, and apart from it: the bell never costs the mail.
        await this.bestEffort.run("Failed to file invitation inbox entry", () =>
          this.fileInInbox(invitation.email, project, inviterName),
        );
      } catch (error) {
        this.log.warn("Failed to enqueue invitation email", {
          invitationId: invitation.id,
          error,
        });
      }
    },
  });

  /**
   * The bell's entry is settled by the accept (#Q3026): left unread, it would
   * point at a page that no longer lists the invitation. Only this entry: the
   * invitee's other messages stay as they are, and the accept never pays for a
   * failure here.
   */
  protected onInvitationAccepted = $hook({
    on: "organization:invitation:accepted",
    handler: async ({ invitation, acceptedBy }) => {
      await this.bestEffort.run(
        "Failed to mark invitation inbox entry read",
        async () => {
          const project = await this.projects.findOne({
            where: { organizationId: { eq: invitation.organizationId } },
          });
          if (!project) return;

          const scope = `project:${project.id}`;
          const updated = await this.inboxEntries.updateMany(
            {
              userId: { eq: acceptedBy.id },
              template: { eq: this.invitationInbox.name },
              scope: { eq: scope },
              readAt: { isNull: true },
            },
            { readAt: this.dateTime.nowISOString() },
          );
          // A write outside the framework's inbox paths: it reports itself,
          // so the invitee's tabs drop the count live.
          if (updated.length > 0) {
            await this.alepha.events.emit("notification:inbox:changed", {
              userId: acceptedBy.id,
              action: "read",
              scope,
              count: updated.length,
              template: this.invitationInbox.name,
            });
          }
        },
      );
    },
  });

  /**
   * An address with no account has no bell, so nothing is pushed for it rather
   * than a skipped receipt per stranger. The contact is the account, not the
   * address: a bounced mailbox is suppressed, and that must not silence a bell.
   */
  protected async fileInInbox(
    email: string,
    project: { id: number; title: string },
    inviterName: string,
  ): Promise<void> {
    const recipient = await this.recipients.resolve(email);
    if (!recipient) return;

    await this.invitationInbox.push({
      contact: `lore-user:${recipient.userId}`,
      lang: this.inbox.lang,
      variables: {
        projectTitle: project.title,
        inviterName,
        href: "/?account=invitations",
        scope: `project:${project.id}`,
      },
    });
  }
}
