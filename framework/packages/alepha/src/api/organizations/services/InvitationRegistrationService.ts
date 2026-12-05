import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { organizationInvitations } from "../entities/organizationInvitations.ts";
import { InvitationTokenService } from "./InvitationTokenService.ts";

export class InvitationRegistrationService {
  protected readonly invitations = $repository(organizationInvitations);
  protected readonly tokens = $inject(InvitationTokenService);
  protected readonly dateTime = $inject(DateTimeProvider);

  public async preAuthorize(
    context: InvitationPreAuthorizationContext,
  ): Promise<{ emailVerified: boolean } | false> {
    const email = context.email.trim().toLowerCase();
    if (context.method === "oauth") {
      if (context.emailVerified !== true) return false;
      return (await this.findPendingFor(email))
        ? { emailVerified: false }
        : false;
    }
    // An email code: a pending invitation for the address is enough. At the
    // send step nothing is proven yet, and that is safe, since the code goes
    // to the invited mailbox and the answer does not change; at verify the
    // code proved the mailbox (`emailVerified: true`), and only that answer
    // creates the account.
    if (context.method === "code") {
      return (await this.findPendingFor(email))
        ? { emailVerified: context.emailVerified === true }
        : false;
    }
    const invitation = await this.tokens.resolve(context.token);
    if (!invitation || invitation.email !== email) return false;
    return { emailVerified: true };
  }

  protected async findPendingFor(email: string) {
    const rows = await this.invitations.findMany({
      where: { email: { eq: email }, status: { eq: "pending" } },
      orderBy: { column: "createdAt", direction: "desc" },
      limit: 1,
    });
    const invitation = rows[0];
    return invitation && !this.dateTime.now().isAfter(invitation.expiresAt)
      ? invitation
      : undefined;
  }
}

export interface InvitationPreAuthorizationContext {
  email: string;
  method: "credentials" | "oauth" | "code";
  provider?: string;
  emailVerified?: boolean;
  token?: string;
}
