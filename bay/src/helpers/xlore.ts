import { AlephaError } from "alepha";

import { AppStore } from "../apps/AppStore.ts";
import { type BackupPolicy, readPolicy } from "./policy.ts";

/**
 * A service's `x-lore` field: the part of a compose file only Bay reads.
 * Named for Lore, never for Bay, because the same field means the same thing
 * on every target a stack may run on.
 */
export interface XLore {
  /** Bay runs the service itself from the app deployed under this name. */
  app?: string;
  /** Labels under the environment's base domain: "@" is the base itself. */
  routes: string[];
  /** The container port routes reach; else the first published one. */
  port?: number;
  /** An app service's runtime image. */
  runtime?: string;
  /** How many replicas of an app service Bay runs: 1..32. */
  replicas?: number;
  /** A raw TCP listener for this container port (MQTT, say). */
  tcp?: number;
  /** Bay terminates TLS on `tcp` with the certificate the client names. */
  tls?: boolean;
  backup?: StackBackup;
}

/**
 * `x-lore.backup`: pg_dump; a SQLite file in one of the service's named
 * volumes, copied consistently from the host; or a command whose stdout is
 * the dump.
 */
export type StackBackup =
  | { postgres: { user: string; db: string }; policy?: BackupPolicy }
  | { sqlite: string; policy?: BackupPolicy }
  | { command: string; restore?: string; policy?: BackupPolicy };

const ROUTE_LABEL = /^(@|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)$/;

import { XLoreError } from "../errors/BayErrors.ts";

export { XLoreError };

/**
 * Read one service's raw `x-lore`, refusing unknown keys and malformed
 * values: a typo is never silently ignored.
 */
export const parseXLore = (
  service: string,
  raw: Record<string, unknown> | undefined,
): XLore => {
  const x: XLore = { routes: [] };
  const fail = (message: string): never => {
    throw new XLoreError(`service ${service}: x-lore.${message}`);
  };
  for (const key of Object.keys(raw ?? {}).sort()) {
    const value = raw![key];
    switch (key) {
      case "app":
        if (typeof value !== "string" || !value)
          fail("app must name the app deployed into this service");
        x.app = value as string;
        break;
      case "routes":
        if (!Array.isArray(value))
          fail('routes must be a list of labels, e.g. ["@", "auth"]');
        for (const item of value as unknown[]) {
          const label = typeof item === "string" ? item : "";
          if (label.includes("."))
            fail(
              `routes: "${label}" is a full domain; the file only names labels ("@", "auth"), full domains are set per environment with \`bay stacks route\``,
            );
          if (!ROUTE_LABEL.test(label))
            fail(
              `routes: "${label}" is not a label: "@" or lowercase letters, digits and hyphens`,
            );
          x.routes.push(label);
        }
        break;
      case "port":
      case "tcp":
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 1 ||
          value > 65535
        )
          fail(`${key} must be a port number`);
        x[key] = value as number;
        break;
      case "tls":
        if (typeof value !== "boolean") fail("tls must be true or false");
        x.tls = value as boolean;
        break;
      case "replicas":
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 1 ||
          value > AppStore.MAX_REPLICAS
        )
          fail(
            `replicas must be an integer from 1 to ${AppStore.MAX_REPLICAS}`,
          );
        x.replicas = value as number;
        break;
      case "runtime":
        if (typeof value !== "string" || !value || /\s/.test(value))
          fail("runtime must be an image reference");
        x.runtime = value as string;
        break;
      case "backup":
        try {
          x.backup = parseBackup(value);
        } catch (error) {
          fail(`backup: ${(error as Error).message}`);
        }
        break;
      default:
        fail(
          `${key} is not a field Bay knows (app, routes, port, runtime, replicas, tcp, tls, backup)`,
        );
    }
  }
  if (x.runtime && !x.app)
    fail("runtime only applies to an app service (x-lore.app)");
  if (x.replicas !== undefined && !x.app)
    fail(
      "replicas only applies to an app service (x-lore.app): Compose runs this one",
    );
  if (x.tls && !x.tcp)
    fail("tls terminates TLS on x-lore.tcp: name the port there");
  if (x.tcp && x.app)
    fail(
      "tcp is for services Compose runs; an app service is reached over HTTP",
    );
  return x;
};

const parseBackup = (value: unknown): StackBackup => {
  const shape =
    'give {postgres: {user, db}}, {sqlite: "/path/in/the/container.db"} or {command: "...", restore: "..."} (each with optional policy)';
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AlephaError(shape);
  const { policy: rawPolicy, ...m } = value as Record<string, unknown>;
  const policy = rawPolicy !== undefined ? readPolicy(rawPolicy) : undefined;
  const withPolicy = <T extends object>(
    base: T,
  ): T & { policy?: BackupPolicy } => (policy ? { ...base, policy } : base);
  if (m.postgres && typeof m.postgres === "object") {
    if (Object.keys(m).length !== 1)
      throw new AlephaError(
        `postgres takes no other key besides policy: ${shape}`,
      );
    const pg = m.postgres as Record<string, unknown>;
    if (typeof pg.user !== "string" || typeof pg.db !== "string")
      throw new AlephaError("postgres needs user and db");
    return withPolicy({ postgres: { user: pg.user, db: pg.db } });
  }
  if (m.sqlite !== undefined) {
    if (Object.keys(m).length !== 1)
      throw new AlephaError(
        `sqlite takes no other key besides policy: ${shape}`,
      );
    if (
      typeof m.sqlite !== "string" ||
      !m.sqlite.startsWith("/") ||
      m.sqlite.split("/").includes("..")
    )
      throw new AlephaError(
        "sqlite is the database's absolute path in the container",
      );
    return withPolicy({ sqlite: m.sqlite });
  }
  if (typeof m.command !== "string" || !m.command) throw new AlephaError(shape);
  for (const k of Object.keys(m))
    if (k !== "command" && k !== "restore")
      throw new AlephaError(
        `${k} is not a backup field (command, restore, policy)`,
      );
  if (m.restore !== undefined && (typeof m.restore !== "string" || !m.restore))
    throw new AlephaError(
      "restore must be a command reading the dump on stdin",
    );
  return withPolicy({
    command: m.command,
    ...(m.restore ? { restore: m.restore as string } : {}),
  });
};

/** A route label as a domain under the environment's base. */
export const resolveRoute = (label: string, base: string): string =>
  label === "@" ? base : `${label}.${base}`;
