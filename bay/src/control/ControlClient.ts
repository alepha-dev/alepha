import { existsSync } from "node:fs";

/**
 * Talks to a running Bay over its control socket: HTTP on a Unix socket,
 * JSON in and out.
 */
export class ControlError extends Error {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class ControlClient {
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
    const init: RequestInit & { unix: string } = {
      method,
      unix: socket,
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (body !== undefined) {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`http://bay${path}`, init);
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
