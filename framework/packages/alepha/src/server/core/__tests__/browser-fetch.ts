/**
 * The `fetch` of a browser, for the specs that run a browser's client against
 * a real server.
 *
 * The fetch standard gives a string body `text/plain;charset=UTF-8` when the
 * request names no content type, and the server reads the body by it. Bun 1.5
 * sends none.
 */
const original = globalThis.fetch;

const browserFetch = (input: RequestInfo | URL, init?: RequestInit) => {
  if (typeof init?.body !== "string") {
    return original(input, init);
  }
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) {
    headers.set("content-type", "text/plain;charset=UTF-8");
  }
  return original(input, { ...init, headers });
};

globalThis.fetch = Object.assign(browserFetch, original) as typeof fetch;
