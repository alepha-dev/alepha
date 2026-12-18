import { z } from "alepha";

export const requestParserEnvSchema = z.object({
  /**
   * Trust proxy headers (X-Forwarded-For, X-Real-IP) for client IP resolution.
   *
   * Default: true (modern deployments are typically behind a reverse proxy)
   *
   * Set to false only if your server accepts direct connections without a proxy
   * and you want to use the raw connection IP.
   */
  TRUST_PROXY: z
    .boolean()
    .describe("Trust proxy headers for client IP")
    .meta({ secret: false })
    .default(true),

  /**
   * How many reverse proxies sit in front of this server.
   *
   * `X-Forwarded-For` is append-only and client-writable: a request may
   * arrive already carrying `X-Forwarded-For: 1.2.3.4` before any proxy
   * touched it. Only the entries the trusted proxies appended can be
   * believed, and those are the RIGHTMOST ones - so the client address is
   * the entry this many hops from the right.
   *
   * The default of 1 is the single-proxy deployment (Cloudflare, one Nginx,
   * one load balancer). Raise it only for a chain you actually control:
   * setting it too high walks left into attacker-supplied entries, which is
   * the very bug this exists to close.
   *
   * Ignored when `TRUST_PROXY` is false.
   */
  TRUST_PROXY_HOPS: z
    .integer()
    .min(1)
    .describe("Number of trusted reverse proxies in front of this server")
    .meta({ secret: false })
    .default(1),
});
