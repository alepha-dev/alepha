/**
 * Lore's own request to a hostname through Cloudflare, when a front door
 * adopts it (#Q4873): before DNS moves, through a throwaway probe name the
 * tunnel forwards with the real Host header, and after, to the hostname
 * itself. A class so a spec swaps it, as it swaps the Cloudflare API.
 */
export class FrontDoorProber {
  static readonly TIMEOUT_MS = 10_000;

  /**
   * The status a GET of `url` answers, `0` when nothing answered. Redirects
   * are not followed: a redirect is the app answering.
   */
  async status(url: string): Promise<number> {
    try {
      const response = await globalThis.fetch(url, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(FrontDoorProber.TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status;
    } catch {
      return 0;
    }
  }

  /**
   * Whether a status is the app answering, rather than Cloudflare saying it
   * could not reach the origin (`502`, `503`, `504`, `530`) or nothing at
   * all (`0`). A `404` or a `401` is an app that answered.
   */
  static answered(status: number): boolean {
    return status > 0 && status < 500;
  }
}
