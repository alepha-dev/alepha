import { AccountService } from "@lore/core/api";
import { accounts } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

/**
 * The nightly re-check of every Cloudflare account's token (#Q4959, epic
 * #E206), so a token revoked or expired in Cloudflare shows as Invalid,
 * and rings `account.invalid`, within a day rather than at the next deploy.
 * #Q4968 deleted it with the legacy hosts' sweep it sat beside; #Q5229
 * restored it.
 *
 * Split in two, as the hosts' sweep was: a fan-out that reads ids and
 * pushes one job per account, and the per-account job that asks
 * Cloudflare, with its own retry and timeout, so one slow account never
 * holds the others and each leaves its own execution row.
 *
 * On `0 3 * * *`, with the other daily purges: a Worker's cron triggers are
 * counted per account, so it shares an expression rather than adding one.
 *
 * ⚠️ `dateTime.travel()` releases every `$job` cron in the container, so
 * this runs in any spec in this module that travels: assert end state,
 * never call counts.
 */
export class DeployAccountCredentialJobs {
  protected readonly log = $logger();
  protected readonly accountRows = $repository(accounts);
  protected readonly accounts = $inject(AccountService);

  /**
   * The fan-out: one push per Cloudflare account that is not revoked. It
   * contacts nothing itself.
   *
   * No `key` on the pushes: a key dedupes against any earlier row with no
   * window, so tonight's push would dedupe against last night's. The cron's
   * lock already claims a tick once across every replica.
   */
  public readonly recheckCloudflareAccounts = $job({
    name: "accounts.recheck-cloudflare",
    description:
      "Pushes one credential re-check per Cloudflare account, nightly.",
    cron: "0 3 * * *",
    timeout: [60, "seconds"],
    retry: { retries: 2 },
    handler: async () => {
      const rows = await this.accountRows.findMany({
        where: { provider: { eq: "cloudflare" }, revokedAt: { isNull: true } },
        columns: ["id"],
        orderBy: [{ column: "createdAt", direction: "asc" }],
      });
      if (rows.length === 0) {
        return;
      }
      await this.recheckCloudflareAccount.pushMany(
        rows.map((account) => ({ payload: { accountId: account.id } })),
      );
      this.log.info("Queued cloudflare account credential re-checks", {
        accounts: rows.length,
      });
    },
  });

  /**
   * One account's re-check, through `AccountService.reverify`: a
   * Cloudflare it cannot reach marks the account `inconclusive`, which
   * stays usable, and one that turns invalid raises `account.invalid`
   * once.
   */
  public readonly recheckCloudflareAccount = $job({
    name: "accounts.recheck-cloudflare-one",
    description: "Re-checks one Cloudflare account token.",
    schema: z.object({ accountId: accounts.schema.shape.id }),
    retry: { retries: 2 },
    timeout: [30, "seconds"],
    handler: async ({ payload }) => {
      const account = await this.accountRows.findOne({
        where: { id: { eq: payload.accountId } },
      });
      if (!account || account.revokedAt) {
        // Deleted or revoked between the fan-out and here.
        return;
      }
      const status = await this.accounts.reverify(account);
      if (status === "invalid" && account.status === "active") {
        this.log.info("An account credential went invalid", {
          accountId: account.id,
        });
      }
    },
  });
}
