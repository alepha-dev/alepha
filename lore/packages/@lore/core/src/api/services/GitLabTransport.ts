import { $inject, Alepha } from "alepha";
import { BadRequestError, ServiceUnavailableError } from "alepha/server";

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
  protected readonly alepha = $inject(Alepha);
  protected readonly addresses = $inject(GitLabAddressPolicy);

  /**
   * GitLab gives up on a webhook after 10 s; Lore gives its API as long.
   */
  public static readonly TIMEOUT_MS = 10_000;

  async send(request: GitHubHttpRequest): Promise<GitHubHttpResponse> {
    // Before every request, so a name that resolves to a private address
    // since the account was saved is refused too (#Q5180).
    const checked = await this.addresses.check(request.url);
    if (checked.refusal) throw new BadRequestError(checked.refusal);
    if (checked.unresolved) throw this.unreachable(request.url);
    if (
      checked.addresses?.length &&
      this.alepha.meta.build.runtime !== "workerd"
    ) {
      // Connected to an address the check approved, never to what the
      // name answers a moment later (#Q5222).
      try {
        return await this.pinned(request, checked.addresses);
      } catch {
        throw this.unreachable(request.url);
      }
    }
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
      throw this.unreachable(request.url);
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return { status: response.status, headers, body: await response.text() };
  }

  /**
   * The request over `node:https` (or `node:http`), connected to one of
   * `addresses` whatever the name resolves to now (#Q5222): all of them are
   * offered, so a host with several answers, or an IPv6 one this server
   * cannot route, is reached as `fetch` would reach it. The URL keeps its
   * host, so the Host header, the TLS server name and the certificate check
   * are the name's. Redirects are not followed, as with `redirect:
   * "manual"`.
   */
  protected async pinned(
    request: GitHubHttpRequest,
    addresses: string[],
  ): Promise<GitHubHttpResponse> {
    const url = new URL(request.url);
    const http =
      url.protocol === "https:"
        ? await import("node:https")
        : await import("node:http");
    const answers = addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
    const body =
      request.body === undefined ? undefined : Buffer.from(request.body);
    return await new Promise((resolve, reject) => {
      const outgoing = http.request(
        url,
        {
          method: request.method,
          headers: {
            ...request.headers,
            // A length, as `fetch` sends it, never a chunked body.
            ...(body ? { "content-length": String(body.byteLength) } : {}),
          },
          lookup: (_host, options, callback) => {
            if ((options as { all?: boolean } | undefined)?.all) {
              (callback as (e: null, a: object[]) => void)(null, answers);
            } else {
              callback(null, answers[0]!.address, answers[0]!.family);
            }
          },
          timeout: GitLabTransport.TIMEOUT_MS,
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
          incoming.on("error", reject);
          incoming.on("end", () => {
            const headers: Record<string, string> = {};
            for (const [key, value] of Object.entries(incoming.headers)) {
              if (value === undefined) continue;
              headers[key.toLowerCase()] = Array.isArray(value)
                ? value.join(", ")
                : value;
            }
            resolve({
              status: incoming.statusCode ?? 0,
              headers,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
      outgoing.on("timeout", () =>
        outgoing.destroy(new Error("GitLab did not answer in time")),
      );
      outgoing.on("error", reject);
      if (body) outgoing.write(body);
      outgoing.end();
    });
  }

  /**
   * A network failure, naming GitLab's host and nothing else.
   */
  protected unreachable(url: string): ServiceUnavailableError {
    return new ServiceUnavailableError(
      `GitLab at ${new URL(url).host} could not be reached`,
    );
  }
}
