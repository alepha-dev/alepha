import { $env, $inject, z } from "alepha";
import { $cache } from "alepha/cache";
import { EmailProvider } from "alepha/email";
import { $logger } from "alepha/logger";
import { CronProvider } from "alepha/scheduler";

/**
 * What the watch remembers of one URL between two ticks.
 */
export interface UrlState {
  /**
   * Failures in a row, reset by a success.
   */
  failures: number;
  /**
   * Whether a "down" mail went out and no "up" one since.
   */
  down: boolean;
}

/**
 * Watches Lore from outside Lore (#E200, #Q4863): every minute, a GET of
 * each URL of `UPTIME_URLS`; two failures in a row mail `UPTIME_EMAILS`
 * that it is down, and the first success after that mails that it is back.
 *
 * Its whole config is its own environment, never read from Lore, so it
 * still speaks when Lore does not answer. Its memory between two ticks is
 * `$cache`, which a Worker with no database keeps in KV.
 */
export class UptimeWatch {
  static readonly CRON = "* * * * *";
  static readonly FAILURES_TO_ALERT = 2;
  static readonly TIMEOUT_MS = 10_000;

  protected readonly env = $env(
    z.object({
      UPTIME_URLS: z
        .text({
          description:
            "The URLs to watch, comma separated. Lore's `/version` answers without a database read.",
        })
        .default("https://lore.alepha.app/version"),
      UPTIME_EMAILS: z
        .text({ description: "Who is mailed, comma separated." })
        .default(""),
    }),
  );
  protected readonly log = $logger();
  protected readonly email = $inject(EmailProvider);
  protected readonly cron = $inject(CronProvider);
  protected readonly states = $cache<UrlState>({ name: "uptime-state" });

  constructor() {
    this.cron.createCronJob("uptime.watch", UptimeWatch.CRON, () =>
      this.tick(),
    );
  }

  /**
   * The URLs watched.
   */
  get urls(): string[] {
    return UptimeWatch.list(this.env.UPTIME_URLS);
  }

  /**
   * One round: every URL probed, every change of state mailed.
   */
  async tick(): Promise<void> {
    await Promise.all(this.urls.map((url) => this.watch(url)));
  }

  protected async watch(url: string): Promise<void> {
    const before = (await this.states.get(url)) ?? { failures: 0, down: false };
    const failure = await this.probe(url);
    const after: UrlState = failure
      ? { failures: before.failures + 1, down: before.down }
      : { failures: 0, down: false };

    if (
      failure &&
      !before.down &&
      after.failures >= UptimeWatch.FAILURES_TO_ALERT
    ) {
      after.down = true;
      await this.mail(
        `DOWN: ${url}`,
        `${url} failed ${after.failures} checks in a row, one minute apart. The last one: ${failure}.`,
      );
    } else if (!failure && before.down) {
      await this.mail(`UP: ${url}`, `${url} answers again.`);
    }
    await this.states.set(url, after);
  }

  /**
   * Undefined when the URL answered 2xx or 3xx, else what went wrong.
   */
  async probe(url: string): Promise<string | undefined> {
    try {
      const response = await globalThis.fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(UptimeWatch.TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status < 400 ? undefined : `HTTP ${response.status}`;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  protected async mail(subject: string, body: string): Promise<void> {
    const to = UptimeWatch.list(this.env.UPTIME_EMAILS);
    if (to.length === 0) {
      this.log.warn("No UPTIME_EMAILS: not mailed", { subject });
      return;
    }
    try {
      await this.email.send({ to, subject, body });
    } catch (error) {
      // The next change of state mails again; a failed mail never stops the
      // state from being kept.
      this.log.error("The uptime mail failed", { subject, error });
    }
  }

  static list(value: string): string[] {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
}
