/**
 * How long a device authorization stays usable, in seconds.
 *
 * RFC 8628 suggests a "reasonably short" lifetime. Ten minutes is long enough
 * for someone to move to another device and read their email, short enough that
 * a leaked user code is worthless by the time it is found.
 */
export const DEVICE_CODE_TTL_SECONDS = 600;

/**
 * Seconds a client must wait between polls.
 */
export const DEVICE_POLL_INTERVAL_SECONDS = 5;

/**
 * Wrong user codes one approver may try before the service stops answering.
 *
 * RFC 8628 §5.2 asks for a ceiling here, and 35 bits of entropy over a ten
 * minute window makes guessing hopeless on paper - but "hopeless on paper" is
 * what every unthrottled endpoint says right up until the alphabet or the TTL
 * changes. Five is generous for someone squinting at another screen.
 */
export const DEVICE_USER_CODE_MAX_ATTEMPTS = 5;
