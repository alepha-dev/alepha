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
export const backupPolicySchema = z
  .object({
    enabled: z.boolean().optional(),
    schedule: z
      .object({
        /** Five-field cron, in the machine's local time. */
        cron: z.string().optional(),
        /** A duration instead of a cron: `6h`. */
        every: z.string().optional(),
      })
      .optional(),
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
  const parsed = backupPolicySchema.safeParse(raw);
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

/** One line saying what the policy does, and which layer said so. */
export const policyLine = (p: EffectivePolicy): string => {
  const when = !p.enabled
    ? `schedule off (${p.sources.enabled ?? "built-in"}): only \`bay apps backup --now\` takes one`
    : `${p.cron ? `cron ${p.cron}` : `every ${p.every! / 60_000}m`} (${p.sources.schedule})`;
  const deploy = p.onDeploy
    ? `, and before each deploy (${p.sources.onDeploy})`
    : "";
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
  const keeps =
    p.prune === "lifecycle"
      ? "pruned by the bucket's lifecycle rules"
      : keepsEverything(p)
        ? "keeps every backup"
        : `keeps ${counts.join(", ")}`;
  const verify = p.verifyEvery
    ? `restore test every ${Math.round(p.verifyEvery / 3600_000)}h`
    : "restore test off";
  return `${when}${deploy}; ${keeps}; ${verify}`;
};
