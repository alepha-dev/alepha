import { existsSync } from "node:fs";

import { $inject } from "alepha";
import { HttpClient } from "alepha/server";

import { BayOutput } from "../core/BayOutput.ts";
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
  /** The code of a refusal by a Bay that is leaving (`BayLeaving`). */
  public static readonly LEAVING = "BAY_LEAVING";
  public static readonly UNREACHABLE = "BAY_UNREACHABLE";

  protected readonly http = $inject(HttpClient);
  protected readonly out = $inject(BayOutput);

  /** How long {@link requestWaiting} waits for a Bay that is leaving. */
  public waitMillis = 3 * 60_000;
  public retryMillis = 1_000;

  /**
   * {@link request}, waiting out an upgrade or a restart of this Bay rather
   * than failing on it (#Q6586): a deploy, a backup or a restore that meets
   * one, from a person, a CI job or the framework's adapter over ssh.
   *
   * Sent again only after a refusal that says nothing was done, or while no
   * Bay answers after such a refusal (the socket is gone between the two
   * Bays). A Bay that never answered, or a connection lost once the request
   * was taken, fails at once: what it had started is not known.
   */
  public requestWaiting<M extends ControlMethod, P extends ControlPathFor<M>>(
    socket: string,
    method: M,
    path: P,
    body?: ControlRequest<`${M} ${P}` & ControlRouteKey>,
    timeoutMs?: number,
  ): Promise<ControlResponse<`${M} ${P}` & ControlRouteKey>>;
  public requestWaiting<T = unknown>(
    socket: string,
    method: ControlMethod,
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<T>;
  public async requestWaiting<T = unknown>(
    socket: string,
    method: ControlMethod,
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    let refusal: ControlError | undefined;
    let deadline = 0;
    for (;;) {
      try {
        return await this.request<T>(socket, method, path, body, timeoutMs);
      } catch (error) {
        const code =
          error instanceof ControlError ? error.data.code : undefined;
        if (code === ControlClient.LEAVING) {
          if (!refusal) {
            deadline = performance.now() + this.waitMillis;
            this.out.error(
              "Bay is upgrading or restarting: waiting for it to be back",
            );
          }
          refusal = error as ControlError;
        } else if (!refusal || code !== ControlClient.UNREACHABLE) {
          throw error;
        }
        if (performance.now() >= deadline) throw refusal;
        await Bun.sleep(this.retryMillis);
      }
    }
  }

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
          { status: 503, code: ControlClient.UNREACHABLE },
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
        {
          status: response.status,
          code: (json as { code?: string } | undefined)?.code,
        },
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
