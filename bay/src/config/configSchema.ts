import { MACHINE_CONFIG_SECRET_KEYS } from "@lore/core/machine";
import { type Infer, z } from "alepha";

import { backupPolicySchema } from "../backups/policy.ts";
import { DURATION_PATTERN } from "./duration.ts";

/**
 * `config.json`: what this machine is meant to do. Written by `bay set` and
 * by Lore's remote sync, read by the daemon, never by hand-edit only (an
 * edit by hand is fine; `bay set` validates first and reloads the daemon).
 *
 * Four namespaces, one per concern: `lore` (the link), `metrics`, `apps`,
 * `runners`. No `version` key: the file is validated against the running
 * Bay's schema, and a key a newer Bay wrote is kept, not refused (the
 * objects are loose), so a rollback never breaks on it.
 *
 * A string that may be long (a token, a key) is `z.string()`, not
 * `z.text()`: `z.text()` stops at 255 characters, and a Cloudflare tunnel
 * token is longer.
 */
const duration = z
  .string()
  .regex(DURATION_PATTERN, "a duration is a number and a unit: 30s, 1m, 2h");

export const loreConfigSchema = z
  .object({
    /** Lore's address, `https://lore.alepha.app`. No link without it. */
    url: z.url().optional(),
    /**
     * This machine's bearer, `mch_live_...`. A one-time enrolment token
     * (`mch_enr_...`) put here is traded for the bearer on the next start.
     */
    token: z.string().optional(),
    /**
     * The npm registry Bay installs itself from: npmjs by default, a mirror
     * behind a proxy.
     */
    registry: z.url().optional(),
  })
  .loose();

export const metricsConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    interval: duration.default("1m"),
    /** systemd units to watch, reported when they fail or recover. */
    units: z.array(z.string()).default([]),
  })
  .loose();

export const ingressModeSchema = z.enum(["cloudflare", "caddy", "none"]);

export const appsConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    dataDir: z.string().optional(),
    /** Apps with no domain of their own answer on `<name>[-<env>].<baseDomain>`. */
    baseDomain: z.string().optional(),
    proxy: z
      .object({
        bind: z.string().default("127.0.0.1"),
        port: z.number().int().min(1).max(65535).default(8080),
      })
      .loose()
      .prefault({}),
    ingress: z
      .object({
        mode: ingressModeSchema.default("none"),
        cloudflare: z
          .object({
            tunnelToken: z.string().optional(),
            replicas: z.number().int().min(1).max(4).default(2),
          })
          .loose()
          .prefault({}),
        caddy: z
          .object({
            acmeEmail: z.email().optional(),
            acmeCa: z.url().optional(),
            httpPort: z.number().int().min(1).max(65535).default(80),
            httpsPort: z.number().int().min(1).max(65535).default(443),
          })
          .loose()
          .prefault({}),
      })
      .loose()
      .prefault({}),
    backup: z
      .object({
        enabled: z.boolean().default(false),
        target: z.enum(["s3", "dir"]).default("s3"),
        /** The folder of a `dir` target, on another disk than `dataDir`. */
        path: z.string().optional(),
        endpoint: z.url().optional(),
        bucket: z.string().optional(),
        prefix: z.string().default("apps"),
        region: z.string().default("auto"),
        accessKeyId: z.string().optional(),
        secretAccessKey: z.string().optional(),
        schedule: z.string().default("0 3 * * *"),
        /**
         * The rest of the global backup policy (retention, onDeploy,
         * verify); `enabled` and `schedule` above win over its own.
         */
        policy: backupPolicySchema.optional(),
      })
      .loose()
      .prefault({}),
    /**
     * The bucket apps keep their uploads in once `bay apps storage migrate`
     * moved them there. Never the backup credentials: an app holding them
     * could delete every backup.
     */
    storage: z
      .object({
        endpoint: z.url().optional(),
        bucket: z.string().optional(),
        prefix: z.string().default("uploads"),
        region: z.string().default("auto"),
        accessKeyId: z.string().optional(),
        secretAccessKey: z.string().optional(),
      })
      .loose()
      .prefault({}),
  })
  .loose();

/**
 * What `runners:memoryMax` takes: `off`, a share of the host's memory from
 * `1%` to `100%`, or a size of 64 MB or more (`16G`, `512M`, a number of
 * bytes). Less would kill every job as it starts.
 */
export const MEMORY_MAX_PATTERN =
  /^(?:off|(?:100(?:\.0+)?|[1-9]\d?(?:\.\d+)?)%|\d+(?:\.\d+)?\s*[KMGT]?)$/i;

/** The smallest size `runners:memoryMax` takes, in bytes. */
export const MEMORY_MAX_FLOOR = 64 * 1024 * 1024;

const memoryMaxBytes = (value: string): number | undefined => {
  const size = /^(\d+(?:\.\d+)?)\s*([KMGT]?)$/i.exec(value.trim());
  if (!size) return undefined;
  const power = size[2] ? "KMGT".indexOf(size[2].toUpperCase()) + 1 : 0;
  return Number(size[1]) * 1024 ** power;
};

export const runnersConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    /**
     * The unprivileged user agent jobs run as. Required when Bay runs as root:
     * a job never runs as uid 0.
     */
    user: z.string().optional(),
    workDir: z.string().optional(),
    /** The PATH jobs see, captured by `bay runners setup`. */
    path: z.string().optional(),
    /** A GitHub Enterprise host for Copilot (data residency). */
    copilotHost: z.string().nullable().default(null),
    fetchTtlSeconds: z.number().int().min(0).default(300),
    concurrency: z
      .object({
        write: z.number().int().min(0).default(1),
        read: z.number().int().min(0).default(8),
        chat: z.number().int().min(0).default(4),
      })
      .loose()
      .prefault({}),
    idleTimeout: duration.default("30m"),
    /**
     * The most memory one agent job may use (#Q5210), its processes
     * together: a share of the host's memory (`50%`), a size (`16G`, `512M`)
     * or `off`. A job past it is killed alone by the kernel and fails
     * saying so. Applies on Linux when Bay's cgroup is delegated to it
     * (`Delegate=yes`, which `bay install` writes).
     */
    memoryMax: z
      .string()
      .regex(
        MEMORY_MAX_PATTERN,
        "a share of the host's memory (50%), a size (16G, 512M) or off",
      )
      .refine(
        (value) =>
          (memoryMaxBytes(value) ?? MEMORY_MAX_FLOOR) >= MEMORY_MAX_FLOOR,
        "a job needs at least 64M",
      )
      .default("50%"),
  })
  .loose();

export const configSchema = z
  .object({
    lore: loreConfigSchema.prefault({}),
    metrics: metricsConfigSchema.prefault({}),
    apps: appsConfigSchema.prefault({}),
    runners: runnersConfigSchema.prefault({}),
  })
  .loose();

export type BayConfig = Infer<typeof configSchema>;

/**
 * The keys whose values `bay get` masks unless `--reveal`, as colon paths.
 */
export const SECRET_KEYS: string[] = [
  "lore:token",
  ...MACHINE_CONFIG_SECRET_KEYS,
];

/**
 * `bay set apps true` means `bay set apps:enabled true`: a module name alone
 * is its `enabled` switch.
 */
export const MODULE_SHORTHANDS = ["metrics", "apps", "runners"];
