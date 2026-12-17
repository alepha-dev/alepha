import { AlephaError } from "alepha";

/**
 * Shared Cloudflare v4 API constants, credential checks, auth headers, and
 * JSON envelope/error parsing used by both `CloudflareProvisionClient` and
 * `CloudflareDeployClient` (#Q5475).
 *
 * Workerd-safe: imports no Node APIs and never reads `process.env`.
 */
export class CloudflareApiClient {
  public static readonly BASE_URL = "https://api.cloudflare.com/client/v4";

  /**
   * Ensure both `apiToken` and `accountId` were explicitly supplied rather
   * than falling back to process environment variables.
   */
  public static assertCredentials(
    options: { apiToken: string; accountId: string },
    messages: { token: string; account: string },
  ): void {
    if (!options.apiToken) {
      throw new AlephaError(messages.token);
    }
    if (!options.accountId) {
      throw new AlephaError(messages.account);
    }
  }

  /**
   * Build bearer auth headers, optionally merging caller-specific headers
   * such as `content-type` or `cf-r2-jurisdiction`.
   */
  public static authHeaders(
    token: string,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    return {
      authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  /**
   * Collapse whitespace and bound a raw error body snippet for readable
   * non-JSON / HTTP status diagnostics.
   */
  public static formatSnippet(text: string): string {
    return text.slice(0, 200).replace(/\s+/g, " ").trim();
  }

  /**
   * Parse a Cloudflare v4 JSON response envelope `{ success, result, errors, messages }`.
   * Throws an `AlephaError` naming the HTTP method, path, status, and errors on
   * non-JSON responses or `success: false`.
   */
  public static async parseEnvelope<T, M = { message?: string }>(
    response: Response,
    method: string,
    path: string,
  ): Promise<{ result: T; messages: M[] }> {
    const text = await response.text();
    let json: {
      success?: boolean;
      result?: T;
      errors?: Array<{ message: string }>;
      messages?: M[];
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new AlephaError(
        `Cloudflare returned a non-JSON response (${method} ${path}, HTTP ${response.status}): ${CloudflareApiClient.formatSnippet(text) || "<empty body>"}`,
      );
    }

    if (!json.success) {
      throw new AlephaError(
        `Cloudflare API error (${method} ${path}): ${(json.errors ?? []).map((it) => it.message).join(", ") || `HTTP ${response.status}`}`,
      );
    }

    return {
      result: json.result as T,
      messages: json.messages ?? [],
    };
  }
}
