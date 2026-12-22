import { $hook, $inject, Alepha, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { type Account, accounts } from "../entities/accounts.ts";
import type { AccountExhaustion } from "../schemas/accountExhaustionSchema.ts";
import type { HostJobSummary } from "./HostJobs.ts";

declare module "alepha" {
  interface Hooks {
    /**
     * An agent account ran out of credit (#Q5162): the first job it stopped
     * since it last worked. Raised once per exhaustion, never per job.
     */
    "account:exhausted": {
      accountId: string;
      accountName: string;
      /**
       * The project that holds the account.
       */
      projectId: number;
      job: HostJobSummary;
      exhaustion: AccountExhaustion;
    };
    /**
     * An account out of credit works again (#Q5162): a job of it succeeded,
     * or a member verified it by hand. Everything held for it may start.
     */
    "account:recovered": {
      accountId: string;
      accountName: string;
      projectId: number;
      /**
       * `job` when a job of it succeeded, `verified` when a member said so.
       */
      by: "job" | "verified";
    };
    /**
     * An account out of credit reached its `retryAt` (#Q5162): one job may
     * try it, the probe. Whoever holds work for it starts one, not all.
     */
    "account:retry": {
      accountId: string;
      accountName: string;
      projectId: number;
    };
  }
}

/**
 * An agent account out of credit (#Q5162, #Q5161).
 *
 * A job its provider stopped for want of credit ("Credit balance is too
 * low") ends failed with a reason starting with {@link PREFIX}: a failure of
 * the account, not of the work (`HostJobService.end` classifies it through
 * {@link reasonOf}). Its end marks the account exhausted
 * (`accounts.exhaustion`), and from then on:
 *
 * - no job starts on it (`HostJobService.refusalOf`, `PromptRunService`): a
 *   run by hand is refused with the reason, a triggered one moves to another
 *   account or waits;
 * - at `retryAt` one job may try it (`account:retry`): if it stops out of
 *   credit again, `retryAt` moves on, doubling from
 *   {@link FIRST_RETRY_MINUTES} up to {@link LAST_RETRY_MINUTES};
 * - a job of it that succeeds, or a member verifying it by hand once it is
 *   topped up, ends it (`account:recovered`): what waited for it starts.
 *
 * Only an agent job that ran with a project account counts: a host's own
 * sign-in is not an account Lore holds.
 */
export class AccountCreditService {
  /**
   * How the reason of a job stopped out of credit starts.
   */
  public static readonly PREFIX = "out_of_credit:";

  /**
   * What an agent says when the account has no credit left: Anthropic's
   * "Credit balance is too low", and the words other providers use for the
   * same. A rate limit or a usage window is not one: it resets by itself
   * (`AccountQuotaService`).
   */
  public static readonly PATTERN =
    /credit balance (?:is )?too low|insufficient[_ ](?:credits?|credit balance)/i;

  /**
   * The longest final reply read for the words above: an agent stopped by
   * its account replies with that error alone, while a reply that merely
   * talks about credit (a summary of work on this very feature) is longer
   * and is never taken for one.
   */
  public static readonly MAX_REPLY = 300;

  /**
   * What a run refused on an account out of credit says, after its name:
   * that job did nothing, and does not count as one more stop.
   */
  public static readonly REFUSED = "is out of credit since";

  /**
   * Whether a job failed for its account's credit: stopped by it, or
   * refused before it started. Neither is a fault of the work, so a
   * trigger does not count it toward disabling itself.
   */
  public static isCreditFailure(reason: string | undefined | null): boolean {
    return (
      AccountCreditService.isOutOfCreditReason(reason) ||
      !!reason?.includes(` ${AccountCreditService.REFUSED} `)
    );
  }

  /**
   * What a job stopped out of credit left behind, appended to its reason:
   * the work a resume picks up (#Q5161).
   */
  public static readonly LEFT = "left unfinished:";

  public static readonly FIRST_RETRY_MINUTES = 30;
  public static readonly LAST_RETRY_MINUTES = 12 * 60;

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly accounts = $repository(accounts);

  /**
   * Raises `account:retry` once an exhausted account's `retryAt` came.
   */
  public readonly retry = $job({
    name: "accounts.credit-retry",
    description:
      "Lets one job try an agent account that ran out of credit, once its backoff ended.",
    schema: z.object({ accountId: z.uuid(), retryAt: z.string() }),
    retention: { ok: { days: 2 }, error: { days: 14 } },
    handler: async ({ payload }) => {
      const account = await this.accounts.findOne({
        where: { id: { eq: payload.accountId } },
      });
      // Recovered since, or pushed further by another stop: that one's
      // own retry job comes later.
      if (account?.exhaustion?.retryAt !== payload.retryAt) return;
      if (account.revokedAt) return;
      await this.alepha.events.emit("account:retry", {
        accountId: account.id,
        accountName: account.name,
        projectId: account.projectId,
      });
    },
  });

  /**
   * Whether a job's reason says its account ran out of credit.
   */
  public static isOutOfCreditReason(
    reason: string | undefined | null,
  ): boolean {
    return !!reason?.startsWith(AccountCreditService.PREFIX);
  }

  /**
   * Whether a job stopped out of credit left work a resume picks up: a
   * quest still in progress, a pull request still a draft (#Q5161).
   */
  public static isStranded(reason: string | undefined | null): boolean {
    return (
      AccountCreditService.isOutOfCreditReason(reason) &&
      reason!.includes(`(${AccountCreditService.LEFT}`)
    );
  }

  /**
   * The reason a failed agent job is recorded with when its agent said it
   * ran out of credit, or undefined when it did not. `left` is what the job
   * left unfinished, when it did.
   */
  public static reasonOf(
    outcome: { reason?: string; result?: string },
    left?: string,
  ): string | undefined {
    const reason = outcome.reason?.trim() ?? "";
    // Lore's own refusal names the account out of credit: that job never
    // ran, so it is not one more stop. A job already classified as another
    // kind of stop keeps its own reason.
    if (reason.includes(` ${AccountCreditService.REFUSED} `)) return undefined;
    if (/^(?:unfinished|context_limit):/.test(reason)) return undefined;
    const reply = outcome.result?.trim() ?? "";
    const said = AccountCreditService.PATTERN.test(reason)
      ? reason
      : reply.length <= AccountCreditService.MAX_REPLY &&
          AccountCreditService.PATTERN.test(reply)
        ? reply
        : undefined;
    if (!said) return undefined;
    const text = said
      .replace(/^quota_exceeded:\s*/, "")
      .replace(new RegExp(`^${AccountCreditService.PREFIX}\\s*`), "")
      .slice(0, 500);
    // What it left goes first, so no cut at the reason's length ever drops
    // the marker a resume reads (#Q5161).
    const why = left
      ?.replace(/^unfinished:\s*/, "")
      .replace(/^the agent exited \d+ with\s*/, "")
      .trim();
    return why
      ? `${AccountCreditService.PREFIX} (${AccountCreditService.LEFT} ${why}) ${text}`
      : `${AccountCreditService.PREFIX} ${text}`;
  }

  /**
   * The minutes before the `strikes`-th retry: 30, 60, 120, ... 720.
   */
  public static backoffMinutes(strikes: number): number {
    return Math.min(
      AccountCreditService.FIRST_RETRY_MINUTES * 2 ** Math.max(0, strikes - 1),
      AccountCreditService.LAST_RETRY_MINUTES,
    );
  }

  /**
   * The account's exhaustion while it holds, or undefined: none, revoked,
   * or its `retryAt` has come (a job may try it).
   */
  public holding(account: {
    exhaustion?: AccountExhaustion | null;
    revokedAt?: string | null;
  }): AccountExhaustion | undefined {
    const exhaustion = account.exhaustion ?? undefined;
    if (!exhaustion || account.revokedAt) return undefined;
    if (Date.parse(exhaustion.retryAt) <= this.dateTime.nowMillis()) {
      return undefined;
    }
    return exhaustion;
  }

  /**
   * Why a job must not take the account now, or undefined when it may.
   * `known` is its row, when the caller read it already.
   */
  public async refusal(
    ref: { id: string; name: string },
    known?: Account,
  ): Promise<string | undefined> {
    const account =
      known ?? (await this.accounts.findOne({ where: { id: { eq: ref.id } } }));
    const exhaustion = account ? this.holding(account) : undefined;
    if (!exhaustion) return undefined;
    return AccountCreditService.refusalText(ref.name, exhaustion);
  }

  public static refusalText(
    name: string,
    exhaustion: AccountExhaustion,
  ): string {
    return `The agent account "${name}" ${AccountCreditService.REFUSED} ${exhaustion.at}: top it up and verify it on Settings > Accounts, or pick another account. Lore tries it again at ${exhaustion.retryAt}`;
  }

  /**
   * Marks the account out of credit, or pushes its retry further when it
   * already was and a job started since its last stop failed the same way.
   * Answers whether this began an exhaustion (`account:exhausted` raised).
   */
  public async exhaust(job: HostJobSummary): Promise<boolean> {
    const ref = job.input.agentAccount;
    if (!ref) return false;
    const account = await this.accounts.findOne({
      where: { id: { eq: ref.id } },
    });
    if (!account || account.revokedAt) return false;
    // One read of the clock (#Q5185): `at` and `retryAt` come from the same
    // instant, so a fresh exhaustion's retry is exactly its backoff away.
    const now = this.dateTime.now();
    const known = account.exhaustion ?? undefined;
    // While it holds, a stop says nothing new: several runs stopped by the
    // same empty balance count once. Once its retry came, only a job queued
    // since then is a probe, and only the first probe to stop pushes the
    // retry on: one strike per window, however many tried.
    if (known) {
      if (Date.parse(known.retryAt) > now.valueOf()) return false;
      if (job.queuedAt < known.retryAt) return false;
    }
    const strikes = known ? known.strikes + 1 : 1;
    const retryAt = now
      .add(AccountCreditService.backoffMinutes(strikes), "minute")
      .toISOString();
    const exhaustion: AccountExhaustion = {
      at: known?.at ?? now.toISOString(),
      reason: (job.reason ?? "").slice(0, 500),
      jobId: job.id,
      retryAt,
      strikes,
    };
    // A claim, never a plain write: two jobs ending at once must not both
    // begin an exhaustion (two notifications) or both strike.
    const claimed = await this.accounts.updateMany(
      known
        ? {
            id: { eq: account.id },
            exhaustion: { isNotNull: true },
            // The window this stop read is still the account's.
            updatedAt: { eq: account.updatedAt },
          }
        : { id: { eq: account.id }, exhaustion: { isNull: true } },
      { exhaustion },
    );
    if (AccountCreditService.count(claimed) === 0) return false;
    await this.retry.push(
      { accountId: account.id, retryAt },
      {
        key: `credit-retry:${account.id}:${retryAt}`,
        delay: [
          Math.max(
            1,
            Math.ceil((Date.parse(retryAt) - this.dateTime.nowMillis()) / 1000),
          ),
          "seconds",
        ],
      },
    );
    if (known) return false;
    await this.alepha.events.emit("account:exhausted", {
      accountId: account.id,
      accountName: account.name,
      projectId: account.projectId,
      job,
      exhaustion,
    });
    return true;
  }

  /**
   * Ends an account's exhaustion: a job of it succeeded, or a member
   * verified it. Answers whether it was exhausted.
   */
  public async recover(
    accountId: string,
    by: "job" | "verified",
  ): Promise<boolean> {
    const account = await this.accounts.findOne({
      where: { id: { eq: accountId } },
    });
    if (!account?.exhaustion) return false;
    const cleared = await this.accounts.updateMany(
      { id: { eq: accountId }, exhaustion: { isNotNull: true } },
      { exhaustion: null as never },
    );
    if (AccountCreditService.count(cleared) === 0) return false;
    await this.alepha.events.emit("account:recovered", {
      accountId: account.id,
      accountName: account.name,
      projectId: account.projectId,
      by,
    });
    return true;
  }

  /**
   * A job of an account ended: stopped out of credit, it exhausts the
   * account; succeeded, it ends the account's exhaustion.
   */
  protected readonly onJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job }) => {
      if (job.kind !== "agent") return;
      const accountId = job.input.agentAccount?.id;
      if (!accountId) return;
      try {
        if (
          job.status === "failed" &&
          AccountCreditService.isOutOfCreditReason(job.reason)
        ) {
          await this.exhaust(job);
        } else if (job.status === "succeeded") {
          await this.recover(accountId, "job");
        }
      } catch (error) {
        this.log.warn("An account's credit state was not recorded", {
          jobId: job.id,
          accountId,
          error,
        });
      }
    },
  });

  protected static count(result: unknown): number {
    if (Array.isArray(result)) return result.length;
    return result ? 1 : 0;
  }
}
