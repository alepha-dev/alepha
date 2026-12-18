/**
 * Default KV binding name used in wrangler configuration.
 */
export const KV_DEFAULT_BINDING = "KV_CACHE";

/**
 * Cloudflare KV refuses an `expirationTtl` below 60 seconds.
 */
export const KV_MIN_EXPIRATION_TTL = 60;
