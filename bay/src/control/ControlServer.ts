import { chmod, chown, mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";

import type { BayPathSet } from "../core/BayPaths.ts";
import { BayLeaving, ControlRefusal } from "../errors/BayErrors.ts";
import {
  CONTROL_ROUTES,
  type ControlMethod,
  type ControlPathFor,
  type ControlRequest,
  type ControlRouteKey,
} from "../schemas/controlSchema.ts";
import { ControlClient } from "./ControlClient.ts";

export { ControlRefusal };

export type ControlHandler<Body = unknown> = (request: {
  body: Body;
  url: URL;
}) => unknown;

/**
 * The control socket: how `bay` commands reach the running daemon (`set`
 * reloads it, `stop` stops it, `apps deploy` hands it a bundle).
 *
 * HTTP over a Unix socket (`Bun.serve({ unix })`), JSON in and out. Its
 * file mode is the permission model:
 *
 * - **system mode** (`/run/bay/control.sock`): `0660`, group `bay-control`
 *   (which `install.sh` creates), so a non-root deploy user in that group can
 *   deploy over SSH without root; `0600` when the group does not exist.
 * - **user mode**: `0600`.
 *
 * Modules add their routes with `route()` before the daemon starts. Known
 * routes in {@link CONTROL_ROUTES} have their request payloads validated with
 * Zod at the socket boundary (returning `400` on invalid payloads).
 */
export class ControlServer {
  public static readonly GROUP = "bay-control";
  /**
   * How long a stopping server still takes what reached it before its socket
   * file was gone.
   */
  public static readonly SETTLE_MILLIS = 50;
  /**
   * How long {@link stop} then waits for the answers in progress. A handler
   * may run for minutes: past this, its connection is cut.
   */
  public static readonly DRAIN_MILLIS = 2_000;

  protected readonly log = $logger();
  protected readonly client = $inject(ControlClient);
  protected readonly routes = new Map<string, ControlHandler>();
  protected server?: ReturnType<typeof Bun.serve>;
  protected socket?: string;

  public route<M extends ControlMethod, P extends ControlPathFor<M>>(
    method: M,
    path: P,
    handler: ControlHandler<ControlRequest<`${M} ${P}` & ControlRouteKey>>,
  ): void;
  public route(
    method: ControlMethod,
    path: string,
    handler: ControlHandler,
  ): void;
  public route(
    method: ControlMethod,
    path: string,
    handler: ControlHandler<any>,
  ): void {
    const key = `${method} ${path}`;
    if (this.routes.has(key)) {
      throw new AlephaError(`control route ${key} is registered twice`);
    }
    this.routes.set(key, handler);
  }

  public registeredRoutes(): string[] {
    return [...this.routes.keys()].sort();
  }

  public async start(paths: BayPathSet): Promise<void> {
    const socket = paths.socket;
    if (await this.client.alive(socket)) {
      throw new AlephaError(
        `another Bay already answers on ${socket}: stop it first (bay stop${paths.mode === "user" ? " --user" : ""})`,
      );
    }
    await rm(socket, { force: true });
    await mkdir(dirname(socket), {
      recursive: true,
      mode: paths.mode === "system" ? 0o755 : 0o700,
    });

    this.server = Bun.serve({
      unix: socket,
      // Bun's default, 10 seconds, cuts a pending request that has no body
      // (oven-sh/bun#51770), while its handler still works: an image pull, a
      // backup bucket's check (#Q6879). Only local commands reach the socket.
      idleTimeout: 0,
      fetch: async (request) => {
        const response = await this.handle(request);
        // One connection, one request: a client never sends its next one on
        // a connection that stop() is about to cut.
        response.headers.set("connection", "close");
        return response;
      },
    });

    this.socket = socket;

    const gid = paths.mode === "system" ? await this.groupId() : undefined;
    if (gid !== undefined) {
      await chown(socket, 0, gid);
      await chmod(socket, 0o660);
    } else {
      await chmod(socket, 0o600);
    }
    this.log.info(
      `control socket ${socket} (${gid !== undefined ? `0660, group ${ControlServer.GROUP}` : "0600"})`,
    );
  }

  /**
   * Stop, and answer first what is in flight, for a bounded time (#Q6888): a
   * request this Bay refuses because it leaves has to get that refusal, or
   * `ControlClient.requestWaiting` fails on the lost connection.
   */
  public async stop(): Promise<void> {
    const server = this.server;
    const socket = this.socket;
    this.server = undefined;
    this.socket = undefined;
    if (!server || !socket) return;
    // The file goes first, so nobody connects any more, and the server still
    // listens for a moment: closing it at once resets a connection it has not
    // accepted yet. ⚠️ `stop(false)` unlinks the path once more, whoever owns
    // it by then: a Bay that starts within that moment loses its file. A
    // successor does not, it waits for this process to exit.
    await rm(socket, { force: true });
    await Bun.sleep(ControlServer.SETTLE_MILLIS);
    await Promise.race([
      server.stop(false),
      Bun.sleep(ControlServer.DRAIN_MILLIS),
    ]);
    await server.stop(true);
  }

  protected async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;
    const handler = this.routes.get(key);
    if (!handler) {
      return Response.json({ error: `no route ${key}` }, { status: 404 });
    }
    let body: unknown;
    if (request.method !== "GET") {
      const text = await request.text();
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        return Response.json(
          { error: "the body is not JSON" },
          { status: 400 },
        );
      }
    }
    try {
      if (key in CONTROL_ROUTES) {
        const schema = CONTROL_ROUTES[key as ControlRouteKey].request;
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          throw new ControlRefusal(
            { status: 400 },
            { message: this.formatValidationError(parsed.error) },
          );
        }
        body = parsed.data;
      }
      const result = await handler({ body, url });
      return Response.json(result ?? { ok: true });
    } catch (error) {
      const status = error instanceof ControlRefusal ? error.data.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (status >= 500) {
        this.log.error(
          `control ${request.method} ${url.pathname} failed`,
          error,
        );
      }
      return Response.json(
        {
          error: message,
          ...(error instanceof BayLeaving
            ? { code: ControlClient.LEAVING }
            : {}),
        },
        { status },
      );
    }
  }

  protected formatValidationError(error: {
    issues?: Array<{ path?: Array<PropertyKey>; message?: string }>;
  }): string {
    const issue = error.issues?.[0];
    if (!issue) return "invalid request payload";
    const path = issue.path?.length ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message ?? "invalid value"}`;
  }

  /** The gid of `bay-control`, or undefined when the group does not exist. */
  protected async groupId(): Promise<number | undefined> {
    let groups: string;
    try {
      groups = await readFile("/etc/group", "utf8");
    } catch {
      return undefined;
    }
    for (const line of groups.split("\n")) {
      const [name, , gid] = line.split(":");
      if (name === ControlServer.GROUP && gid) {
        return Number(gid);
      }
    }
    return undefined;
  }
}
