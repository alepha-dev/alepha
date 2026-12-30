import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

/**
 * What npm says of `@alepha/bay` (#Q6580): the newest build of the `latest`
 * channel, and whether a version is published yet. Read by this Lore alone,
 * and rarely: an answer is kept for a minute, a failure too, so a machine
 * reporting in never waits twice on a registry that is down.
 *
 * A service of its own, and the seam a spec substitutes: nothing reaches npm
 * from one.
 */
export class BayRegistry {
  public static readonly URL = "https://registry.npmjs.org";
  public static readonly PACKAGE = "@alepha%2fbay";
  /**
   * The dist-tag CI moves on every verified push to `main`. npm's own
   * `latest` tag is the last release, not the channel of that name.
   */
  public static readonly LATEST_CHANNEL_TAG = "main";
  public static readonly FRESH_MILLIS = 60_000;
  public static readonly TIMEOUT_MILLIS = 5_000;

  protected readonly dateTime = $inject(DateTimeProvider);

  protected build?: { at: number; answer: Promise<string | undefined> };
  /** The last build read, however old. */
  protected known?: string;
  /** Published once is published for good. */
  protected readonly published = new Set<string>();
  protected readonly missing = new Map<string, number>();

  /**
   * The newest build of the `latest` channel, a minute old at most.
   * Undefined when there is none yet; throws when npm does not answer.
   */
  public async latestBuild(): Promise<string | undefined> {
    const now = this.dateTime.nowMillis();
    if (!this.build || now - this.build.at >= BayRegistry.FRESH_MILLIS) {
      this.build = { at: now, answer: this.readTag() };
    }
    this.known = await this.build.answer;
    return this.known;
  }

  /**
   * {@link latestBuild} for a page: the last one read at once, refreshed
   * behind it, and undefined when npm does not answer.
   */
  public async knownBuild(): Promise<string | undefined> {
    const fresh = this.latestBuild().catch(() => undefined);
    return this.known ?? (await fresh);
  }

  /** Whether npm has this very version. Throws when it does not answer. */
  public async has(version: string): Promise<boolean> {
    if (this.published.has(version)) return true;
    const now = this.dateTime.nowMillis();
    const asked = this.missing.get(version);
    if (asked !== undefined && now - asked < BayRegistry.FRESH_MILLIS) {
      return false;
    }
    const response = await this.get(`/${BayRegistry.PACKAGE}/${version}`);
    await response.body?.cancel().catch(() => {});
    if (response.ok) {
      this.missing.delete(version);
      this.published.add(version);
      return true;
    }
    if (response.status !== 404) {
      throw new AlephaError(`npm answered ${response.status}`);
    }
    this.missing.set(version, now);
    return false;
  }

  protected async readTag(): Promise<string | undefined> {
    const response = await this.get(
      `/-/package/${BayRegistry.PACKAGE}/dist-tags`,
    );
    if (!response.ok) {
      throw new AlephaError(`npm answered ${response.status}`);
    }
    const tags = (await response.json()) as Record<string, unknown>;
    const tag = tags[BayRegistry.LATEST_CHANNEL_TAG];
    return typeof tag === "string" ? tag : undefined;
  }

  protected get(path: string): Promise<Response> {
    return globalThis.fetch(`${BayRegistry.URL}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(BayRegistry.TIMEOUT_MILLIS),
    });
  }
}
