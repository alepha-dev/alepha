import { AccountService } from "@lore/core/api";
import { accounts, hosts } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { HostCloudflareService } from "../services/HostCloudflareService.ts";

/**
 * Every night, every Cloudflare token is asked again whether it still works.
 *
 * A token revoked or narrowed at Cloudflare is otherwise discovered by the
 * first person a deploy refuses, which is after the fact. This makes it a
 * day, at most, and tells the one person who can fix it.
 *
 * ## Two jobs, because one host is one unit of work
 *
 * The cron selects the ids and pushes; {@link recheckCloudflareHost} does
 * one host. Until 2026-09-20 this was a single handler looping over every
 * row and awaiting one Cloudflare round-trip each, serially, inside the
 * scheduled Worker invocation, with a per-row `try`/`catch` as the only
 * isolation. Unbounded in a number nobody controls, and a failure meant
 * waiting a day.
 *
 * What the split buys: per-host retry with backoff instead of the next
 * night, real isolation rather than a catch that counts the failure as
 * `inconclusive`, an admin-visible execution row per host, and a
 * scheduled invocation that returns in milliseconds.
 *
 * What it costs: the one summary line naming `checked / valid / flipped /
 * inconclusive` is gone, since the work no longer happens in one place.
 * Each execution row carries its own outcome, which is the better record.
 *
 * On `0 3 * * *`, with the other daily purges. It ran at `0 0 * * *`
 * alongside `QuestJobs` until 2026-09-20; that sweep went hourly, which
 * would have left this job holding a whole expression by itself. A
 * Worker's cron triggers are counted per account and shared across every
 * Worker on it, so an expression with one tenant is a slot every app on
 * the account pays for (`HostCommandJobs` records the same reasoning;
 * the crons reach the Worker from `dist/manifest.json`). Midnight carried
 * no meaning here - the window this job promises is "within a day".
 *
 * ⚠️ `dateTime.travel()` releases every `$job` cron in the container, so
 * this runs in any spec in this module that travels. Its own spec therefore
 * asserts the rows' end state and the outbox's contents, never call counts.
 */
export class HostCredentialJobs {
  protected readonly log = $logger();
  protected readonly hosts = $repository(hosts);
  protected readonly cloudflare = $inject(HostCloudflareService);
  protected readonly accountRows = $repository(accounts);
  protected readonly accounts = $inject(AccountService);

  /**
   * The fan-out. Reads ids and pushes; it contacts nothing itself.
   *
   * No `key` on the pushes. A key dedupes against ANY existing row with
   * that key, with no window, so `host.id` would dedupe tonight's push
   * against last night's completed row and the sweep would never run
   * twice. Dating the key would work and costs two queries per host;
   * the instant lock already claims a tick once across every replica, so
   * it would be buying a guarantee that is already held.
   *
   * It declares `retry` for the same reason the per-host job does: a
   * daily tick that fails has otherwise lost a day. A retry re-pushes
   * hosts the first attempt may already have pushed, which is safe -
   * re-probing a token is idempotent, and the first pass has by then
   * written `credentialError`, so `wasValid` is false and no owner is
   * emailed twice.
   */
  public readonly recheckCloudflareHosts = $job({
    name: "hosts.recheck-cloudflare",
    description: "Pushes one credential re-check per Cloudflare host, nightly.",
    cron: "0 3 * * *",
    // One minute: since the split this is one SELECT and one batched
    // insert, and it contacts nothing. The Cloudflare round-trips live in
    // hosts.recheck-cloudflare-one, which carries its own 30 s.
    timeout: [60, "seconds"],
    retry: { retries: 2 },
    handler: async () => {
      const rows = await this.hosts.findMany({
        where: { type: { eq: "cloudflare" } },
        columns: ["id"],
        orderBy: [{ column: "createdAt", direction: "asc" }],
      });
      if (rows.length === 0) {
        return;
      }

      await this.recheckCloudflareHost.pushMany(
        rows.map((host) => ({ payload: { hostId: host.id } })),
      );
      this.log.info("Queued cloudflare host credential re-checks", {
        hosts: rows.length,
      });
    },
  });

  /**
   * One host's re-check.
   *
   * ⚠️ `wasValid` is read HERE, before the probe, and that ordering is the
   * whole edge the email is triggered on: a row that was already invalid
   * last night sends nothing tonight. It cannot be hoisted into the
   * fan-out - by the time this runs, the row is what it is.
   *
   * An `inconclusive` answer is a completed execution, not a failure. It
   * means Cloudflare could not be reached, {@link HostCloudflareService.recheck}
   * deliberately leaves the row untouched for exactly that case, and a
   * retry fifteen minutes later would re-probe an outage for nothing.
   * A genuine throw - a broken fetch, a database error - propagates, and
   * that is what `retry` is for.
   */
  public readonly recheckCloudflareHost = $job({
    name: "hosts.recheck-cloudflare-one",
    description:
      "Re-checks one Cloudflare host token; a valid one that turns invalid raises host.credential_invalid.",
    schema: z.object({ hostId: hosts.schema.shape.id }),
    retry: { retries: 2 },
    timeout: [30, "seconds"],
    handler: async ({ payload }) => {
      const host = await this.hosts.findOne({
        where: { id: { eq: payload.hostId } },
      });
      if (!host) {
        // Deleted between the fan-out and here. Nothing to check and
        // nothing wrong.
        return;
      }

      const wasValid = this.cloudflare.credentialStatus(host) === "valid";
      const check = await this.cloudflare.recheck(host);

      if (check.outcome === "inconclusive") {
        this.log.info("Could not reach Cloudflare to re-check a host", {
          hostId: host.id,
        });
        return;
      }
      // A valid token that failed raised `host.credential_invalid` in the
      // same write (`HostCloudflareService.recheck`, #Q3627): telling people
      // is the subscriptions' job (#Q3890).
      if (check.outcome === "failed" && wasValid)
        this.log.info("A host credential went invalid", { slug: host.slug });
    },
  });

  /**
   * The same sweep for Cloudflare accounts (#Q4959, epic #E206), beside the
   * hosts' until #E207 retires them: one push per account that is not
   * revoked, on the same tick. The shape and the reasons are the hosts'.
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
   * One account's re-check, through `AccountService.reverify`: an
   * `inconclusive` answer keeps the account as it was, with the reason.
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
