import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { accounts } from "../entities/accounts.ts";
import { hostJobs } from "../entities/hostJobs.ts";
import type { AccountQuotaWindow } from "../schemas/accountQuotaWindowSchema.ts";

/**
 * An agent account's quota, as its jobs report it (#Q5010, epic #E206).
 *
 * Claude Code's stream-json carries, during a run, `rate_limit_event` lines
 * naming a window (`five_hour`, `seven_day`, a per-model one), its status
 * and, since late 2026, its utilization and reset time. Every job of a
 * subscription account so already says how much of it is spent, with no
 * extra call and no secret opened: this keeps the last value per window on
 * the account, from each stdout chunk a job's log stores.
 *
 * A line cut across two chunks is missed; the next event of the run, which
 * Claude Code sends on every turn, carries the same windows.
 *
 * A Copilot job says it too (#Q5257): Copilot CLI prints no quota, so Bay
 * asks GitHub with the job's account token once the job has ended, and
 * writes the answer as its own ACP extension notification,
 * `{"method":"_bay/quota","params":{"windows":{"monthly":{...}}}}`, its
 * fields named as a Claude window's. `monthly` is the month's included
 * allowance, reset on the first of the next month.
 *
 * A window `rejected` until a time still ahead refuses the account's jobs
 * ({@link limitedRefusal}): the run would end on the same limit, later.
 */
export class AccountQuotaService {
  protected readonly log = $logger();
  protected readonly accounts = $repository(accounts);
  protected readonly jobs = $repository(hostJobs);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The windows a chunk of stream-json reports, in the order they come.
   * Each event names its `rateLimitType` and, on newer CLIs, every window
   * under `unifiedWindows`; a field an event leaves out stays absent, so
   * {@link merge} keeps the last known one.
   */
  public static windowsOf(chunk: string, seenAt: string): AccountQuotaWindow[] {
    if (!AccountQuotaService.mayReport(chunk)) return [];
    const found: AccountQuotaWindow[] = [];
    for (const line of chunk.split("\n")) {
      if (!AccountQuotaService.mayReport(line)) continue;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        // Cut across two chunks: the next event carries the same windows.
        continue;
      }
      const windows = AccountQuotaService.reportedWindows(event);
      for (const [window, value] of Object.entries(windows)) {
        const item = AccountQuotaService.windowOf(window, value, seenAt);
        if (item) found.push(item);
      }
    }
    return found;
  }

  /**
   * The method of Bay's own quota line in an ACP job's log (#Q5257).
   */
  public static readonly BAY_QUOTA_METHOD = "_bay/quota";

  /**
   * Whether a chunk or a line may carry a quota report: a string search,
   * so every other chunk costs no parse.
   */
  public static mayReport(text: string): boolean {
    return (
      text.includes("rate_limit_event") ||
      text.includes(AccountQuotaService.BAY_QUOTA_METHOD)
    );
  }

  /**
   * The windows one parsed line reports, by name: a Claude
   * `rate_limit_event`'s, or Bay's `_bay/quota` notification's. Empty for
   * any other line.
   */
  protected static reportedWindows(event: any): Record<string, any> {
    if (!event || typeof event !== "object") return {};
    if (event.method === AccountQuotaService.BAY_QUOTA_METHOD) {
      const windows = event.params?.windows;
      return windows && typeof windows === "object" && !Array.isArray(windows)
        ? { ...windows }
        : {};
    }
    if (event.type !== "rate_limit_event") return {};
    const info = event.rate_limit_info;
    if (!info || typeof info !== "object") return {};
    const windows: Record<string, any> =
      info.unifiedWindows && typeof info.unifiedWindows === "object"
        ? { ...info.unifiedWindows }
        : {};
    if (
      typeof info.rateLimitType === "string" &&
      !windows[info.rateLimitType]
    ) {
      windows[info.rateLimitType] = info;
    }
    return windows;
  }

  /**
   * Eight days: the weekly window, and a day of slack.
   */
  public static readonly LONGEST_WINDOW_MS = 8 * 24 * 3600 * 1000;

  /**
   * Thirty-two days: a Copilot account's `monthly` window resets on the
   * first of the next month, at most 31 days ahead, and a day of slack.
   */
  public static readonly MONTHLY_WINDOW_MS = 32 * 24 * 3600 * 1000;

  /**
   * The windows that refuse the whole account: a per-model window
   * (`seven_day_opus`) says nothing about a job on another model.
   */
  public static readonly ACCOUNT_WINDOWS = [
    "five_hour",
    "seven_day",
    "monthly",
  ];

  protected static windowOf(
    window: string,
    value: any,
    seenAt: string,
  ): AccountQuotaWindow | undefined {
    if (!value || typeof value !== "object") return undefined;
    if (typeof value.status !== "string" || window.length > 40) {
      return undefined;
    }
    const utilization =
      typeof value.utilization === "number" &&
      value.utilization >= 0 &&
      value.utilization <= 1
        ? value.utilization
        : undefined;
    // Epoch seconds on the wire. A window is a week at most, a month for
    // `monthly`: a reset further than that from when it was seen is not
    // believed, so a bogus value can never hold the account back for long.
    const seen = Date.parse(seenAt);
    const at =
      typeof value.resetsAt === "number" && Number.isFinite(value.resetsAt)
        ? value.resetsAt * 1000
        : Number.NaN;
    const longest =
      window === "monthly"
        ? AccountQuotaService.MONTHLY_WINDOW_MS
        : AccountQuotaService.LONGEST_WINDOW_MS;
    const resetsAt =
      at > 0 && at <= seen + longest ? new Date(at).toISOString() : undefined;
    return {
      window,
      status: value.status.slice(0, 32),
      ...(utilization !== undefined ? { utilization } : {}),
      ...(resetsAt ? { resetsAt } : {}),
      ...(value.isUsingOverage === true ? { overage: true } : {}),
      seenAt,
    };
  }

  /**
   * The account's windows with the new ones laid over, one row per window:
   * a field the new event lacks keeps its last value, unless the window has
   * reset since (a utilization past its `resetsAt` no longer holds).
   */
  public static merge(
    known: readonly AccountQuotaWindow[],
    seen: readonly AccountQuotaWindow[],
  ): AccountQuotaWindow[] {
    const byWindow = new Map(known.map((it) => [it.window, { ...it }]));
    for (const next of seen) {
      const last = byWindow.get(next.window);
      const lastHolds =
        last &&
        !(
          last.resetsAt && Date.parse(last.resetsAt) <= Date.parse(next.seenAt)
        );
      // Whether the plan pays past a window is the latest event's word,
      // never carried over.
      const { overage: _overage, ...kept } = last ?? { overage: undefined };
      byWindow.set(next.window, {
        ...(lastHolds ? kept : {}),
        ...next,
      });
    }
    return [...byWindow.values()];
  }

  /**
   * Keeps what a stored stdout chunk of a job says about its account's
   * quota. Only a job that ran with an account, and only a chunk naming a
   * `rate_limit_event` or Bay's `_bay/quota`: every other chunk costs a
   * string search.
   */
  protected readonly onJobLog = $hook({
    on: "host:job:log",
    handler: async ({ jobId, stream, chunk }) => {
      if (stream !== "stdout" || !AccountQuotaService.mayReport(chunk)) return;
      const job = await this.jobs.findOne({ where: { id: { eq: jobId } } });
      const accountId = job?.input?.agentAccount?.id;
      if (!accountId) return;
      // Claude Code prints these events, and Bay reports a Copilot
      // account's: no other agent's log is believed.
      const agent = job?.input?.agent;
      if (agent && agent !== "claude" && agent !== "copilot") return;
      const seen = AccountQuotaService.windowsOf(
        chunk,
        this.dateTime.nowISOString(),
      );
      if (seen.length === 0) return;
      await this.record(accountId, seen);
    },
  });

  /**
   * Lays windows a job reported over the account's.
   */
  public async record(
    accountId: string,
    seen: readonly AccountQuotaWindow[],
  ): Promise<void> {
    const account = await this.accounts.findOne({
      where: { id: { eq: accountId } },
    });
    if (!account) return;
    await this.accounts.updateById(accountId, {
      quota: AccountQuotaService.merge(account.quota ?? [], seen),
    });
  }

  /**
   * Until when a window refuses the account, if one does: the latest
   * `resetsAt` among its `rejected` windows still ahead.
   */
  public limitedUntil(
    quota: readonly AccountQuotaWindow[] | undefined,
  ): string | undefined {
    const now = this.dateTime.nowMillis();
    let until: string | undefined;
    for (const window of quota ?? []) {
      if (window.status !== "rejected" || !window.resetsAt) continue;
      if (window.overage) continue;
      if (!AccountQuotaService.ACCOUNT_WINDOWS.includes(window.window)) {
        continue;
      }
      const at = Date.parse(window.resetsAt);
      if (at <= now) continue;
      if (!until || at > Date.parse(until)) until = window.resetsAt;
    }
    return until;
  }

  /**
   * Why a job must not take the account now: one of its windows rejected
   * the last run and has not reset.
   */
  public async limitedRefusal(ref: {
    id: string;
    name: string;
  }): Promise<string | undefined> {
    const account = await this.accounts.findOne({
      where: { id: { eq: ref.id } },
    });
    const until = this.limitedUntil(account?.quota);
    if (!until) return undefined;
    return `The agent account "${ref.name}" is rate limited until ${until}: pick another account, or run it after that`;
  }
}
