import { ServiceUnavailableError } from "./ServiceUnavailableError.ts";

/**
 * The 503 the server answers on purpose while its lifecycle refuses work:
 * every request before the app is ready, and `/readyz` while it starts or
 * stops.
 *
 * It is an expected answer, not a fault: a health probe polling a starting
 * app meets it by design, and is told to come back with `Retry-After`. So the
 * server logs it below `error`, without a stack, and an error reporter should
 * not count it as a crash. A 503 an app throws itself (`ServiceUnavailableError`
 * or `HttpError` with `status: 503`) is not one of these, and stays an error.
 *
 * The class alone does not say the answer was this server's: it is
 * registered, so `HttpClient` rebuilds an upstream server's not-ready 503 as a
 * `ServerNotReadyError` too. Only while the app is not ready or is stopping
 * (`!alepha.isReady() || alepha.isStopping()`) is it the server's own.
 *
 * It is still a `ServiceUnavailableError` (`instanceof` holds), so code that
 * handles every 503 alike needs no change.
 */
export const ServerNotReadyError = ServiceUnavailableError.extend({
  name: "SERVER_NOT_READY",
  message: "Server is not ready yet. Please try again later.",
});

export type ServerNotReadyError = InstanceType<typeof ServerNotReadyError>;
