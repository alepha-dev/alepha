import type { ClientRequestOptions } from "alepha/server";

/**
 * The options of a read the page never waits on (#Q5153): a request of its
 * own, sent at low priority, never a `POST /api/_batch` entry.
 *
 * A batch answers when its slowest entry does, so a shell read raised in
 * the same 10 ms window as the page's own (the assistant's status and chat
 * agents, the deployed copies) held the project's first paint for its
 * 250-480 ms. Any request option keeps a call out of the batch
 * (`LinkProvider.isBatchable`), and `priority: "low"` is the one that also
 * says what it is to the browser.
 *
 * ⚠️ In the browser only. On the server, a call with a request option
 * goes over HTTP instead of running in process, and loses the reader's
 * session: a loader that also renders on the server passes it only when
 * `alepha.isBrowser()`.
 *
 * ```ts
 * api.listChatAgents({ params: { projectId } }, sideRead)
 * ```
 */
// alepha-allow no-module-code: a frozen request option, nothing to substitute: a test changes what a call answers, never how it is sent
export const sideRead: ClientRequestOptions = {
  request: { priority: "low" },
};
