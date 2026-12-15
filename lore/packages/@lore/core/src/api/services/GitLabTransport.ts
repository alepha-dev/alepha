import { $inject } from "alepha";
import { ServiceUnavailableError } from "alepha/server";

import type {
  GitHubHttpRequest,
  GitHubHttpResponse,
} from "./GitHubTransport.ts";
import { GitLabAddressPolicy } from "./GitLabAddressPolicy.ts";

/**
 * The one place Lore's GitLab integration calls `fetch` (#Q4971, epic
 * #E208), gitlab.com and self-hosted alike. Same shapes as
 * `GitHubTransport`: plain `fetch`, no SDK, no logger (a request carries a
 * token), and a network failure that names GitLab's host and nothing else.
 *
 * The seam for specs: `alepha.with({ provide: GitLabTransport, use:
 * MemoryGitLabTransport })` (`@lore/core/testing`).
 */
export class GitLabTransport {
  protected readonly addresses = $inject(GitLabAddressPolicy);

  /**
   * GitLab gives up on a webhook after 10 s; Lore gives its API as long.
   */
  public static readonly TIMEOUT_MS = 10_000;

  async send(request: GitHubHttpRequest): Promise<GitHubHttpResponse> {
    // Before every request, so a name that resolves to a private address
    // since the account was saved is refused too (#Q5180).
    await this.addresses.assert(request.url);
    let response: Response;
    try {
      response = await globalThis.fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: "manual",
        signal: AbortSignal.timeout(GitLabTransport.TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableError(
        `GitLab at ${new URL(request.url).host} could not be reached`,
      );
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return { status: response.status, headers, body: await response.text() };
  }
}
