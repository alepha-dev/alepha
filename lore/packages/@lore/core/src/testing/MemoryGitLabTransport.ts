import type {
  GitHubHttpRequest,
  GitHubHttpResponse,
} from "../api/services/GitHubTransport.ts";
import { GitLabTransport } from "../api/services/GitLabTransport.ts";
import type { MemoryGitHubReply } from "./MemoryGitHubTransport.ts";

/**
 * GitLab for specs (#Q4971): routes match `<host><path>` (the path under
 * `/api/v4`), so a spec scripts gitlab.com and a self-hosted instance side
 * by side; every request is recorded; an unscripted one is a 404.
 *
 * ```ts
 * alepha.with({ provide: GitLabTransport, use: MemoryGitLabTransport });
 * const gitlab = alepha.inject(MemoryGitLabTransport);
 * gitlab.on("GET", /^gitlab\.com\/user$/, { json: { id: 1, username: "bot" } });
 * ```
 */
export class MemoryGitLabTransport extends GitLabTransport {
  public readonly requests: GitHubHttpRequest[] = [];

  protected readonly routes: Array<{
    method: string;
    path: RegExp;
    reply: MemoryGitHubReply;
  }> = [];

  on(method: string, path: RegExp, reply: MemoryGitHubReply): this {
    this.routes.unshift({ method, path, reply });
    return this;
  }

  /**
   * `<host><path under /api/v4>` of a request, what routes match.
   */
  static keyOf(url: string): string {
    const parsed = new URL(url);
    return `${parsed.host}${decodeURIComponent(parsed.pathname).replace(/^.*?\/api\/v4/, "")}`;
  }

  sent(method: string, path: RegExp): GitHubHttpRequest[] {
    return this.requests.filter(
      (request) =>
        request.method === method &&
        path.test(MemoryGitLabTransport.keyOf(request.url)),
    );
  }

  override async send(request: GitHubHttpRequest): Promise<GitHubHttpResponse> {
    this.requests.push(request);
    const key = MemoryGitLabTransport.keyOf(request.url);
    for (const route of this.routes) {
      if (route.method !== request.method) continue;
      const match = route.path.exec(key);
      if (!match) continue;
      const reply =
        typeof route.reply === "function"
          ? route.reply(request, match)
          : route.reply;
      return {
        status: reply.status ?? 200,
        headers: { "content-type": "application/json", ...reply.headers },
        body: reply.json === undefined ? "" : JSON.stringify(reply.json),
      };
    }
    return {
      status: 404,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "404 Not Found" }),
    };
  }
}
