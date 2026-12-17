import { existsSync } from "node:fs";

import { $inject } from "alepha";
import { HttpClient } from "alepha/server";

import { ControlError } from "../errors/BayErrors.ts";
import type {
  ControlMethod,
  ControlPathFor,
  ControlRequest,
  ControlResponse,
  ControlRouteKey,
} from "../schemas/controlSchema.ts";

export { ControlError };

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

  public request<M extends ControlMethod, P extends ControlPathFor<M>>(
    socket: string,
    method: M,
    path: P,
    body?: ControlRequest<`${M} ${P}` & ControlRouteKey>,
    timeoutMs?: number,
  ): Promise<ControlResponse<`${M} ${P}` & ControlRouteKey>>;
  public request<T = unknown>(
    socket: string,
    method: ControlMethod,
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<T>;
  public async request<T = unknown>(
    socket: string,
    method: ControlMethod,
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
          { status: 503 },
          {
            message: `no Bay answers at ${socket}: no such file or directory (is it running? BAY_SOCKET names another)`,
          },
        );
      }
      if (/EACCES|EPERM/.test(code)) {
        throw new ControlError(
          { status: 403 },
          {
            message: `permission denied on ${socket}: this user is not in the bay-control group`,
          },
        );
      }
      throw error;
    }
    const text = await response.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!response.ok) {
      throw new ControlError(
        { status: response.status },
        {
          message:
            (json as { error?: string } | undefined)?.error ??
            `${method} ${path} answered ${response.status}`,
        },
      );
    }
    return json as T;
  }
}
