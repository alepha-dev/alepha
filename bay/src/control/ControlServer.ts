import { chmod, chown, mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import type { BayPathSet } from "../core/BayPaths.ts";
import { ControlClient } from "./ControlClient.ts";

export type ControlHandler = (request: { body: unknown; url: URL }) => unknown;

/**
 * A refusal a control route answers with its status and message, rather
 * than a 500.
 */
export class ControlRefusal extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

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
 * Modules add their routes with `route()` before the daemon starts.
 */
export class ControlServer {
  public static readonly GROUP = "bay-control";

  protected readonly log = $logger();
  protected readonly client = $inject(ControlClient);
  protected readonly routes = new Map<string, ControlHandler>();
  protected server?: ReturnType<typeof Bun.serve>;

  public route(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    handler: ControlHandler,
  ): void {
    const key = `${method} ${path}`;
    if (this.routes.has(key)) {
      throw new Error(`control route ${key} is registered twice`);
    }
    this.routes.set(key, handler);
  }

  public async start(paths: BayPathSet): Promise<void> {
    const socket = paths.socket;
    if (await this.client.alive(socket)) {
      throw new Error(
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
      fetch: (request) => this.handle(request),
    });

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

  public async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    await server?.stop(true);
  }

  protected async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const handler = this.routes.get(`${request.method} ${url.pathname}`);
    if (!handler) {
      return Response.json(
        { error: `no route ${request.method} ${url.pathname}` },
        { status: 404 },
      );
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
      const result = await handler({ body, url });
      return Response.json(result ?? { ok: true });
    } catch (error) {
      const status = error instanceof ControlRefusal ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (status >= 500) {
        this.log.error(
          `control ${request.method} ${url.pathname} failed`,
          error,
        );
      }
      return Response.json({ error: message }, { status });
    }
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
