import { $inject } from "alepha";

import {
  type ProjectEventBadge,
  ProjectEventCatalog,
} from "./ProjectEventCatalog.ts";

/**
 * The account project events (#Q5082): an account of any provider is added,
 * revoked or deleted, or a check finds that an account that worked stopped
 * working. Emitted by `AccountService`, in the account's home project, so a
 * Cloudflare account and a Claude subscription ring the same bell. They
 * replace the `agent_account.*` events (#Q4635), whose subscriptions a
 * migration moved here. None carries the secret, nor its hint: the name and
 * the provider say which.
 */
export class AccountProjectEvents {
  protected static readonly EVENTS: Record<
    string,
    { label: string; verb: string; text: string; badge?: ProjectEventBadge }
  > = {
    "account.created": {
      label: "Account added",
      verb: "was added",
      text: "It is listed on Settings > Accounts.",
    },
    "account.revoked": {
      label: "Account revoked",
      verb: "was revoked",
      text: "What used it fails until it is pointed at another account.",
      badge: { tone: "error", label: "Account revoked" },
    },
    "account.deleted": {
      label: "Account deleted",
      verb: "was deleted",
      text: "It is gone from Settings > Accounts.",
    },
    "account.invalid": {
      label: "Account stopped working",
      verb: "stopped working",
      text: "Its provider refused it: replace its secret on Settings > Accounts.",
      badge: { tone: "error", label: "Account invalid" },
    },
  };

  protected readonly catalog = $inject(ProjectEventCatalog);

  constructor() {
    for (const [name, { label, verb, text, badge }] of Object.entries(
      AccountProjectEvents.EVENTS,
    )) {
      this.catalog.register({
        name,
        label,
        ...(badge ? { badge } : {}),
        resource: "accounts",
        subject: "account",
        fields: {
          account: "text",
          provider: "text",
          reason: "text",
          actor_id: "member",
        },
        permission: "account:read",
        message: (it) => ({
          title: `The account ${typeof it.account === "string" ? it.account : ""} ${verb}`,
          text:
            name === "account.invalid" &&
            typeof it.reason === "string" &&
            it.reason
              ? `${it.reason}. ${text}`
              : text,
        }),
      });
    }
  }
}
