import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

/**
 * What Lore's request through a front door came back with: the status, and
 * whether the answer came from an app behind Bay's front-door listener,
 * which marks it with {@link FrontDoorProber.HEADER}.
 */
export interface FrontDoorReach {
  status: number;
  viaBay: boolean;
}

/**
 * Lore's own request to a hostname through Cloudflare, when a front door
 * adopts it (#Q4873): before DNS moves, through a throwaway probe name the
 * tunnel forwards with the real Host header, and after, to the hostname
 * itself. A class so a spec swaps it, as it swaps the Cloudflare API.
 *
 * A status alone proves nothing: the tunnel's catch-all answers `404` to a
 * name its routes do not hold yet, Bay answers `404` to a Host it serves no
 * app for, and a resolver still holding the old record reaches the machine
 * directly. Only Bay's mark says an app answered through the tunnel.
 */
export class FrontDoorProber {
  static readonly TIMEOUT_MS = 10_000;

  /**
   * The response header Bay's front-door listener sets once it routed a
   * request to an app.
   */
  static readonly HEADER = "bay-front-door";

  /**
   * Tries before giving up, 3 s apart: about a minute. A new proxied record
   * answers Cloudflare's error 1016 (530) until it reaches the edge, and
   * edges catch up at different times: measured on the first real host, 5 s
   * before the tunnel answered, and one more 1016 at 30 s. 15 s refused
   * every adopt there (#Q4907).
   */
  static readonly ATTEMPTS = 20;
  static readonly RETRY_MS = 3_000;

  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * A GET of `url`, tried again until an app answers through the tunnel or
   * the attempts run out; the last answer is returned.
   */
  async reach(url: string): Promise<FrontDoorReach> {
    let last: FrontDoorReach = { status: 0, viaBay: false };
    for (let attempt = 0; attempt < FrontDoorProber.ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await this.dateTime.wait(FrontDoorProber.RETRY_MS);
      }
      last = await this.once(url);
      if (FrontDoorProber.answered(last)) {
        return last;
      }
    }
    return last;
  }

  /**
   * One GET. Redirects are not followed: a redirect is the app answering.
   */
  protected async once(url: string): Promise<FrontDoorReach> {
    try {
      const response = await globalThis.fetch(url, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(FrontDoorProber.TIMEOUT_MS),
      });
      await response.body?.cancel();
      return {
        status: response.status,
        viaBay: response.headers.has(FrontDoorProber.HEADER),
      };
    } catch {
      return { status: 0, viaBay: false };
    }
  }

  /**
   * Whether an app answered through the tunnel: Bay's mark, and not
   * Cloudflare saying it could not reach the origin (`502`, `503`, `504`,
   * `530`). A `404` or a `401` from the app is the app answering.
   */
  static answered(reach: FrontDoorReach): boolean {
    return reach.viaBay && reach.status > 0 && reach.status < 500;
  }

  /**
   * The answer, as an error message says it.
   */
  static describe(reach: FrontDoorReach): string {
    if (reach.status === 0) {
      return "no answer";
    }
    return reach.viaBay
      ? String(reach.status)
      : `${reach.status}, not from an app behind the tunnel`;
  }
}
