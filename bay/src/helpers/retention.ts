import { AlephaError } from "alepha";
/**
 * Which backups to keep: the newest few, one per hour, day, week, month
 * and year back to a count each, the last pre-deploy ones, every tagged
 * one, never anything past a maximum age, and always the newest and the
 * last of normal size.
 */

export const TAG_PRE_DEPLOY = "pre-deploy";
export const TAG_PRE_RESTORE = "pre-restore";
export const MAX_TAG_LENGTH = 40;
const TAG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const checkTag = (tag?: string): void => {
  if (!tag) return;
  if (tag.length > MAX_TAG_LENGTH || !TAG_PATTERN.test(tag))
    throw new AlephaError(
      `tag "${tag}": use lowercase letters, digits and single hyphens, ${MAX_TAG_LENGTH} characters at most`,
    );
};

/** `20261215T030000Z`: a backup's folder name, before its tag. */
export const formatStamp = (at: Date): string =>
  at
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll("-", "")
    .replaceAll(":", "");

const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-(.+))?$/;

/** A folder name read back, or undefined when it is not one of ours. */
export const parseStamp = (
  dir: string,
): { at: Date; tag?: string } | undefined => {
  const m = STAMP.exec(dir);
  if (!m) return undefined;
  const at = new Date(
    Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!),
  );
  if (Number.isNaN(at.getTime())) return undefined;
  const tag = m[7];
  if (tag !== undefined) {
    try {
      checkTag(tag);
    } catch {
      return undefined;
    }
  }
  return { at, tag };
};

export interface BackupEntry {
  /** The manifest's key: what names a backup everywhere. */
  key: string;
  at: Date;
  size: number;
  files: number;
  tag?: string;
  /** Every object to delete to remove it, the manifest last. */
  objects: string[];
}

export interface RetentionRules {
  keep: number;
  hourly: number;
  daily: number;
  weekly: number;
  monthly: number;
  yearly: number;
  /** Milliseconds; 0 for no limit. */
  maxAge: number;
  keepPreDeploy: number;
  keepTagged: boolean;
  timezone: string;
}

export interface Decision {
  entry: BackupEntry;
  keep: boolean;
  reasons: string[];
  incomplete?: boolean;
}

export const keepsSomething = (r: RetentionRules): boolean =>
  r.keep > 0 ||
  r.hourly > 0 ||
  r.daily > 0 ||
  r.weekly > 0 ||
  r.monthly > 0 ||
  r.yearly > 0;

/** An incomplete upload younger than this may still be uploading. */
const DEAD_UPLOAD_AGE = 24 * 3600_000;
/** How far back a backup counts toward "normal size". */
const SHRINK_WINDOW = 30 * 24 * 3600_000;

const parts = (at: Date, timeZone: string) => {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => f.find((p) => p.type === t)!.value;
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour") };
};

const isoWeek = (y: number, m: number, d: number): string => {
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const year = date.getUTCFullYear();
  const week = Math.ceil(
    ((date.getTime() - Date.UTC(year, 0, 1)) / 86400_000 + 1) / 7,
  );
  return `${year}-W${String(week).padStart(2, "0")}`;
};

const words = (ms: number): string =>
  ms % 86400_000 === 0
    ? `${ms / 86400_000}d`
    : ms % 3600_000 === 0
      ? `${ms / 3600_000}h`
      : `${Math.round(ms / 60_000)}m`;

/**
 * The plan for a list of complete backups (newest first) and incomplete
 * ones: every backup with keep or delete and why.
 */
export const planRetention = (
  complete: BackupEntry[],
  incomplete: BackupEntry[],
  r: RetentionRules,
  now: Date,
): Decision[] => {
  const out: Decision[] = complete.map((entry) => ({
    entry,
    keep: false,
    reasons: [],
  }));
  const keep = (i: number, reason: string) => {
    out[i]!.keep = true;
    out[i]!.reasons.push(reason);
  };
  const pool: number[] = [];
  const preDeploy: number[] = [];
  complete.forEach((e, i) => {
    if (e.tag === TAG_PRE_DEPLOY) preDeploy.push(i);
    else if (e.tag && r.keepTagged) keep(i, `tagged ${e.tag}`);
    else pool.push(i);
  });
  pool.forEach((i, n) => {
    if (n < r.keep) keep(i, `last ${r.keep}`);
  });
  const periods: Array<[string, number, (at: Date) => string]> = [
    [
      "hourly",
      r.hourly,
      (at) => {
        const p = parts(at, r.timezone);
        return `${p.y}-${p.m}-${p.d} ${p.h}h`;
      },
    ],
    [
      "daily",
      r.daily,
      (at) => {
        const p = parts(at, r.timezone);
        return `${p.y}-${p.m}-${p.d}`;
      },
    ],
    [
      "weekly",
      r.weekly,
      (at) => {
        const p = parts(at, r.timezone);
        return isoWeek(+p.y, +p.m, +p.d);
      },
    ],
    [
      "monthly",
      r.monthly,
      (at) => {
        const p = parts(at, r.timezone);
        return `${p.y}-${p.m}`;
      },
    ],
    ["yearly", r.yearly, (at) => parts(at, r.timezone).y],
  ];
  for (const [name, count, keyOf] of periods) {
    if (count <= 0) continue;
    const seen = new Set<string>();
    for (const i of pool) {
      const k = keyOf(complete[i]!.at);
      if (seen.has(k)) continue;
      seen.add(k);
      if (seen.size > count) break;
      keep(i, `${name} ${k}`);
    }
  }
  preDeploy.forEach((i, n) => {
    if (n < r.keepPreDeploy) keep(i, `last ${r.keepPreDeploy} pre-deploy`);
  });
  if (r.maxAge > 0) {
    const limit = now.getTime() - r.maxAge;
    complete.forEach((e, i) => {
      const pinned = e.tag && e.tag !== TAG_PRE_DEPLOY && r.keepTagged;
      if (out[i]!.keep && e.at.getTime() < limit && !pinned) {
        out[i]!.keep = false;
        out[i]!.reasons = [`older than ${words(r.maxAge)}`];
      }
    });
  }
  const pin = (i: number, reason: string) => {
    if (!out[i]!.keep) out[i]!.reasons = [];
    out[i]!.keep = true;
    out[i]!.reasons.push(reason);
  };
  if (complete.length) pin(0, "newest");
  const normal = lastNormalSize(complete, pool, now);
  if (normal >= 0) pin(normal, "last backup of normal size");
  for (const d of out)
    if (!d.keep && !d.reasons.length) d.reasons = ["no rule keeps it"];

  const oldestKept = out.findLast((d) => d.keep)?.entry.at;
  for (const entry of incomplete) {
    const dead =
      oldestKept &&
      entry.at < oldestKept &&
      now.getTime() - entry.at.getTime() > DEAD_UPLOAD_AGE;
    out.push({
      entry,
      incomplete: true,
      keep: !dead,
      reasons: [
        dead ? "incomplete upload" : "incomplete, may still be uploading",
      ],
    });
  }
  return out;
};

/**
 * When the newest backup is under half the largest of the last 30 days,
 * the last one that was not: a database emptied by mistake must not
 * push its last good copy out.
 */
const lastNormalSize = (
  complete: BackupEntry[],
  pool: number[],
  now: Date,
): number => {
  if (pool.length < 2) return -1;
  const since = now.getTime() - SHRINK_WINDOW;
  let largest = 0;
  for (const i of pool.slice(1)) {
    const e = complete[i]!;
    if (e.at.getTime() >= since && e.size > largest) largest = e.size;
  }
  if (complete[pool[0]!]!.size * 2 >= largest) return -1;
  for (const i of pool.slice(1)) if (complete[i]!.size * 2 >= largest) return i;
  return -1;
};
