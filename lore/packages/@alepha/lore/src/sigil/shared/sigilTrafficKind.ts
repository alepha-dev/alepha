import type { SigilNetwork } from "./sigilNetwork.ts";

/**
 * Hosting and cloud networks whose page views are counted as `bot`, whatever
 * their user-agent says: almost nobody browses from inside a data centre,
 * and the undeclared scraper the paragraph below describes runs from exactly
 * these ranges.
 *
 * Same rule as the user-agent patterns: a number is here because traffic from
 * it was observed, never on suspicion. **Never a network real people browse
 * through**: Cloudflare (13335) is where WARP and many corporate VPNs exit,
 * and the same goes for any consumer VPN or mobile carrier. A misfiled human
 * erases a reader, which is the mistake this classifier must not make.
 */
export const SIGIL_HOSTING_NETWORKS: ReadonlySet<number> = new Set([
  132203, // Tencent Cloud (Singapore)
  45090, // Tencent Cloud
  55990, // Huawei Cloud
  45102, // Alibaba Cloud
  16509, // Amazon AWS
  14618, // Amazon AWS
  396982, // Google Cloud
  8075, // Microsoft Azure
  14061, // DigitalOcean
  16276, // OVH
  24940, // Hetzner
]);

/**
 * `bot` | `human`, from a user-agent string and, when the platform names it,
 * the visitor's network.
 *
 * Two buckets, and the second one is the default. **Ambiguity resolves to
 * `human`**, deliberately and in one direction only: a misclassified bot
 * inflates a number, a misclassified human erases a reader. Those are not the
 * same mistake, so the tie never goes to `bot`.
 *
 * What this catches is a bot that *says so*. That is a smaller claim than it
 * sounds, and the numbers that motivated this dimension say why: on the docs
 * app the largest automated population announced nothing at all - one scraper
 * rotating Chrome/131 across Linux, Windows and macOS with near-identical
 * counts, out of Amazon, Alibaba and Huawei ranges. No user-agent test sees
 * that, and none ever will.
 *
 * The network closes part of that gap: a page view from one of
 * {@link SIGIL_HOSTING_NETWORKS} is `bot` whatever its user-agent claims,
 * unless the visitor is signed in. It
 * needs the platform to name the network (Cloudflare Workers does, Node does
 * not), and a scraper on a network not listed still passes.
 *
 * So `human` here means "not a declared bot and not from a listed hosting
 * network", not "verified human".
 * The honest discriminator remains the behavioural one the envelope already
 * carries, and `sigilEnvelope`'s `engagements` field says it plainly: a
 * scraper driving real headless Chrome sends a perfectly ordinary Chrome
 * user-agent and still never scrolls. This dimension is what makes the
 * declared half filterable; engagement is what tells the truth about the rest.
 *
 * Deliberately not a user-agent parsing library, for the same reason
 * {@link sigilDeviceClass} is not one: those carry thousands of patterns to
 * answer a fine-grained question nobody asks of an analytics rollup, and they
 * need updating to stay accurate.
 *
 * Only a client that executes JavaScript ever reaches the proxy, so a plain
 * `curl` or a fetch-only crawler never arrives here to be classified. The
 * patterns below are therefore the ones that *render*: search and AI
 * renderers, link-preview fetchers, and headless automation.
 */
export const sigilTrafficKind = (
  userAgent: string | undefined,
  network?: SigilNetwork,
  signedIn = false,
): string => {
  // A signed-in visitor is a person with an account, whatever network they
  // browse from (a developer's cloud workstation, a remote desktop): the
  // network rule is for the anonymous scraper only.
  if (!signedIn && network && SIGIL_HOSTING_NETWORKS.has(network.number)) {
    return "bot";
  }

  const ua = (userAgent ?? "").toLowerCase();
  if (!ua) return "human";

  // Checked first, and the reason it exists: `bot` is a substring of ordinary
  // hardware. CUBOT is an Android phone brand, so `CUBOT_X30` would otherwise
  // classify a real person's phone as a crawler - exactly the direction this
  // function is not allowed to be wrong in.
  if (/cubot/.test(ua)) {
    return "human";
  }

  // `bot(?![a-z])` rather than a bare `bot` so the match lands on a word
  // ending: `Googlebot/2.1`, `bingbot`, `GPTBot`, `ClaudeBot`, `Applebot`.
  //
  // The names spelled out after it are the ones carrying no such marker at
  // all, and they are not hypothetical - `GoogleOther` alone was the third
  // most active agent on alepha.dev the week this was written, and matches
  // none of the generic patterns. Each was observed; adding a name here on
  // suspicion is how a reader gets misfiled as a crawler.
  if (
    /bot(?![a-z])|crawl|spider|slurp|headless|phantomjs|puppeteer|playwright|selenium|lighthouse|googleother|google-extended|facebookexternalhit|meta-externalagent|cohere-ai|whatsapp/.test(
      ua,
    )
  ) {
    return "bot";
  }

  return "human";
};
