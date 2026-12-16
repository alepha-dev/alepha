import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";

import { AccountService } from "../services/AccountService.ts";

/**
 * The quarter-hour read of the quota of every account whose provider can
 * tell it (#Q5297): a Copilot account's month, from GitHub, with no job
 * and no machine needed. On the cadence the host job sweep already uses: a
 * shared cron trigger is free on Cloudflare, a new one is not.
 */
export class AccountQuotaJobs {
  protected readonly accounts = $inject(AccountService);

  public readonly readAccountQuotas = $job({
    name: "accounts.read-quotas",
    description:
      "Asks each account's provider how much of its allowance is spent, when the provider can say (a Copilot account's month), and keeps it on the account.",
    cron: "*/15 * * * *",
    timeout: [60, "seconds"],
    handler: async () => {
      await this.accounts.readQuotas();
    },
  });
}
