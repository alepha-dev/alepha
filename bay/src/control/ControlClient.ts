import { existsSync } from "node:fs";

import { $inject } from "alepha";
import { CommandError } from "alepha/command";
import { HttpClient } from "alepha/server";

/**
 * Bay's refusal, carried as a `CommandError` so the CLI prints its sentence
 * on one line and exits 1, rather than a boot failure with a stack.
 */
export class ControlError extends CommandError {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class ControlClient {
  protected readonly http = $inject(HttpClient);

  /** Whether a Bay answers on `socket`. */
  public async alive(socket: string): Promise<boolean> {
    if (!existsSync(socket)) {
      return false;
    }
    try {
      await this.request(socket, "GET", "/v1/status", undefined, 2000);
      return true;
    } catch {
      return false;
    }
  }

  public async request<T = unknown>(
    socket: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    timeoutMs = 30_000,
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.http.fetchRaw(`http://bay${path}`, {
        method,
        unix: socket,
        timeout: timeoutMs,
        headers:
          body === undefined
            ? undefined
            : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      // The two a deploy user meets, said in words a person (and the
      // framework's Bay adapter) can act on, not a fetch stack.
      const code = (error as { code?: string }).code ?? String(error);
      if (/ENOENT|ECONNREFUSED/.test(code)) {
        throw new ControlError(
          `no Bay answers at ${socket}: no such file or directory (is it running? BAY_SOCKET names another)`,
          503,
        );
      }
      if (/EACCES|EPERM/.test(code)) {
        throw new ControlError(
          `permission denied on ${socket}: this user is not in the bay-control group`,
          403,
        );
      }
      throw error;
    }
    const text = await response.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!response.ok) {
      throw new ControlError(
        (json as { error?: string } | undefined)?.error ??
          `${method} ${path} answered ${response.status}`,
        response.status,
      );
    }
    return json as T;
  }
}
