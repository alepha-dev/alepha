import { type Infer, z } from "alepha";
import { parseCronExpression } from "cron-schedule";

import { parseDuration } from "../config/duration.ts";
import type { RetentionRules } from "./retention.ts";

/**
 * A backup policy, as one layer states it. Every field is optional: a
 * layer says only what it changes, and the layers resolve in order,
 * built-in < global (`apps:backup`) < app (what the deploy declares) <
 * operator (`bay apps backup <app> --policy`), each field taking the last
 * layer that sets it.
 */
const scheduleSchema = z.object({
  /** Five-field cron, in the machine's local time. */
  cron: z.string().optional(),
  /** A duration instead of a cron: `6h`. */
  every: z.string().optional(),
});

export const backupPolicySchema = z
  .object({
    enabled: z.boolean().optional(),
    schedule: scheduleSchema.optional(),
    /** A backup tagged `pre-deploy` before every deploy of a running app. */
    onDeploy: z.boolean().optional(),
    retention: z
      .object({
        keep: z.number().int().min(0).max(100000).optional(),
        hourly: z.number().int().min(0).max(100000).optional(),
        daily: z.number().int().min(0).max(100000).optional(),
        weekly: z.number().int().min(0).max(100000).optional(),
        monthly: z.number().int().min(0).max(100000).optional(),
        yearly: z.number().int().min(0).max(100000).optional(),
        maxAge: z.string().optional(),
        keepPreDeploy: z.number().int().min(0).max(1000).optional(),
        keepTagged: z.boolean().optional(),
        /** The timezone hours, days and weeks are counted in. */
        timezone: z.string().optional(),
      })
      .optional(),
    /** `lifecycle`: the bucket's own rules prune, Bay deletes nothing. */
    prune: z.enum(["bay", "lifecycle"]).optional(),
    /** How often a restore test runs on the newest backup, or `off`. */
    verify: z.string().optional(),
  })
  .strict();

export type BackupPolicy = Infer<typeof backupPolicySchema>;

/**
 * A policy as a person or Lore writes one now (`readPolicy`): strict down to
 * `schedule` and `retention`, so a key Bay does not run (`at`, `timezone`,
 * `jitter`) is refused with its name, never dropped for the default
 * schedule. The host's own `config.json` keeps reading the looser
 * {@link backupPolicySchema}: a key an older Bay accepted there must not stop
 * the daemon from starting.
 */
export const strictBackupPolicySchema = backupPolicySchema
  .extend({
    schedule: scheduleSchema.strict().optional(),
    retention: backupPolicySchema.shape.retention.unwrap().strict().optional(),
  })
  .strict();

export type PolicySource = "built-in" | "global" | "app" | "operator";

export interface EffectivePolicy extends RetentionRules {
  enabled: boolean;
  cron?: string;
  /** Milliseconds, when the schedule is a duration. */
  every?: number;
  onDeploy: boolean;
  prune: "bay" | "lifecycle";
  /** Milliseconds between restore tests; 0 for off. */
  verifyEvery: number;
  sources: Record<string, PolicySource>;
}

const MIN_EVERY = 5 * 60_000;
const MIN_MAX_AGE = 24 * 3600_000;
const MIN_VERIFY = 3600_000;

/** The policy's own mistakes, as one message; undefined when it is sound. */
export const checkPolicy = (p: BackupPolicy): void => {
  const problems: string[] = [];
  if (p.schedule?.cron && p.schedule.every)
    problems.push("schedule: cron or every, not both");
  if (p.schedule?.cron) {
    try {
      parseCronExpression(p.schedule.cron);
    } catch (error) {
      problems.push(`schedule.cron: ${(error as Error).message}`);
    }
  }
  if (p.schedule?.every) {
    const ms = parseDuration(p.schedule.every);
    if (ms === undefined || ms < MIN_EVERY)
      problems.push("schedule.every: a duration of at least 5m, such as 6h");
  }
  if (p.retention?.maxAge) {
    const ms = parseDuration(p.retention.maxAge);
    if (ms === undefined || ms < MIN_MAX_AGE)
      problems.push("retention.maxAge: a duration of at least 1d, such as 90d");
  }
  if (p.retention?.timezone) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: p.retention.timezone });
    } catch {
      problems.push(`retention.timezone: unknown zone ${p.retention.timezone}`);
    }
  }
  if (p.verify && p.verify !== "off") {
    const ms = parseDuration(p.verify);
    if (ms === undefined || ms < MIN_VERIFY)
      problems.push("verify: `off` or a duration of at least 1h, such as 7d");
  }
  if (problems.length) throw new Error(problems.join("; "));
};

/** Parse and check a policy a person or Lore wrote. */
export const readPolicy = (raw: unknown): BackupPolicy => {
  const parsed = strictBackupPolicySchema.safeParse(raw);
  if (!parsed.success)
    throw new Error(
      parsed.error.issues
        .map((i) => `${i.path.join(".") || "(policy)"}: ${i.message}`)
        .join("; "),
    );
  checkPolicy(parsed.data);
  return parsed.data;
};

export const BUILT_IN_POLICY: BackupPolicy = {
  enabled: false,
  schedule: { cron: "0 3 * * *" },
  onDeploy: false,
  retention: {
    keep: 14,
    keepPreDeploy: 5,
    keepTagged: true,
    timezone: "UTC",
  },
  prune: "bay",
  verify: "7d",
};

/** Resolve the layers, lowest first, into the policy in force. */
export const resolvePolicy = (
  layers: Array<{ source: PolicySource; policy?: BackupPolicy }>,
): EffectivePolicy => {
  const sources: Record<string, PolicySource> = {};
  const pick = <T>(name: string, get: (p: BackupPolicy) => T | undefined) => {
    let value: T | undefined;
    for (const { source, policy } of layers) {
      const v = policy ? get(policy) : undefined;
      if (v !== undefined) {
        value = v;
        sources[name] = source;
      }
    }
    return value;
  };
  // A schedule is one thing: the layer that sets it sets both halves.
  const schedule = pick("schedule", (p) =>
    p.schedule?.cron || p.schedule?.every ? p.schedule : undefined,
  );
  const r = (name: keyof NonNullable<BackupPolicy["retention"]>) =>
    pick(String(name), (p) => p.retention?.[name]);
  const maxAge = r("maxAge") as string | undefined;
  const verify = pick("verify", (p) => p.verify) ?? "off";
  return {
    enabled: pick("enabled", (p) => p.enabled) ?? false,
    cron: schedule?.cron,
    every: schedule?.every ? parseDuration(schedule.every) : undefined,
    onDeploy: pick("onDeploy", (p) => p.onDeploy) ?? false,
    keep: (r("keep") as number | undefined) ?? 0,
    hourly: (r("hourly") as number | undefined) ?? 0,
    daily: (r("daily") as number | undefined) ?? 0,
    weekly: (r("weekly") as number | undefined) ?? 0,
    monthly: (r("monthly") as number | undefined) ?? 0,
    yearly: (r("yearly") as number | undefined) ?? 0,
    maxAge: maxAge ? (parseDuration(maxAge) ?? 0) : 0,
    keepPreDeploy: (r("keepPreDeploy") as number | undefined) ?? 0,
    keepTagged: (r("keepTagged") as boolean | undefined) ?? true,
    timezone: (r("timezone") as string | undefined) ?? "UTC",
    prune: pick("prune", (p) => p.prune) ?? "bay",
    verifyEvery: verify === "off" ? 0 : (parseDuration(verify) ?? 0),
    sources,
  };
};

/** Whether nothing would ever be deleted under it. */
export const keepsEverything = (p: EffectivePolicy): boolean =>
  p.prune === "lifecycle" ||
  (p.keep === 0 &&
    p.hourly === 0 &&
    p.daily === 0 &&
    p.weekly === 0 &&
    p.monthly === 0 &&
    p.yearly === 0 &&
    p.maxAge === 0);

/**
 * Whether a scheduled backup is due: a cron is due once its latest fire
 * time passed after the last backup, a duration once it elapsed since.
 */
export const isDue = (
  p: EffectivePolicy,
  last: Date | undefined,
  now: Date,
): boolean => {
  if (!p.enabled) return false;
  if (p.cron) {
    const fired = parseCronExpression(p.cron).getPrevDate(now);
    return !last || last < fired;
  }
  if (p.every) return !last || now.getTime() - last.getTime() >= p.every;
  return false;
};

/** When the schedule takes one, in words, and which layer said so. */
export const scheduleWords = (p: EffectivePolicy): string =>
  !p.enabled
    ? `schedule off (${p.sources.enabled ?? "built-in"}): only \`bay apps backup --now\` takes one`
    : `${p.cron ? `cron ${p.cron}` : `every ${p.every! / 60_000}m`} (${p.sources.schedule})`;

/** What retention keeps, in words. */
export const retentionWords = (p: EffectivePolicy): string => {
  const counts = (
    [
      ["last", p.keep],
      ["hourly", p.hourly],
      ["daily", p.daily],
      ["weekly", p.weekly],
      ["monthly", p.monthly],
      ["yearly", p.yearly],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .map(([w, n]) => `${w} ${n}`);
  if (p.maxAge) counts.push(`at most ${Math.round(p.maxAge / 86400_000)}d old`);
  return p.prune === "lifecycle"
    ? "pruned by the bucket's lifecycle rules"
    : keepsEverything(p)
      ? "keeps every backup"
      : `keeps ${counts.join(", ")}`;
};

/** One line saying what the policy does, and which layer said so. */
export const policyLine = (p: EffectivePolicy): string => {
  const deploy = p.onDeploy
    ? `, and before each deploy (${p.sources.onDeploy})`
    : "";
  const verify = p.verifyEvery
    ? `restore test every ${Math.round(p.verifyEvery / 3600_000)}h`
    : "restore test off";
  return `${scheduleWords(p)}${deploy}; ${retentionWords(p)}; ${verify}`;
};

/**
 * The time between two scheduled backups: the duration, or the gap
 * between the cron's fire times around `now`. Undefined when off.
 */
export const backupInterval = (
  p: EffectivePolicy,
  now: Date,
): number | undefined => {
  if (!p.enabled) return undefined;
  if (p.every) return p.every;
  if (!p.cron) return undefined;
  const cron = parseCronExpression(p.cron);
  return cron.getNextDate(now).getTime() - cron.getPrevDate(now).getTime();
};

/**
 * How many intervals a backup may age before it is stale: not one, or a
 * run that starts a minute late would trip it (the Go Bay's `StaleAfter`).
 */
export const STALE_AFTER = 2;

/** Whether the last backup is older than {@link STALE_AFTER} intervals. */
export const isStale = (
  p: EffectivePolicy,
  last: Date | undefined,
  now: Date,
): boolean => {
  const interval = backupInterval(p, now);
  if (!interval) return false;
  if (!last) return true;
  return now.getTime() - last.getTime() > STALE_AFTER * interval;
};

/**
 * When the schedule takes the next backup: `now` when one is due already,
 * undefined when the schedule is off.
 */
export const nextBackupAt = (
  p: EffectivePolicy,
  last: Date | undefined,
  now: Date,
): Date | undefined => {
  if (!p.enabled) return undefined;
  if (isDue(p, last, now)) return now;
  if (p.cron) return parseCronExpression(p.cron).getNextDate(now);
  if (p.every && last) return new Date(last.getTime() + p.every);
  return undefined;
};
