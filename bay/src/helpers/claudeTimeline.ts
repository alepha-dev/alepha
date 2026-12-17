import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  SessionUsageReader,
  type SessionUsageRecord,
} from "@alepha/lore/usage";

import type { JobUsageBucket } from "../runners/results.ts";

/**
 * The most buckets a job sends: twelve hours of minutes, for one model.
 */
export const MAX_USAGE_BUCKETS = 720;

/**
 * A Claude job's usage over time (#Q5165), read from its own Claude Code
 * transcript with the reader the `lore` CLI measures with: what each model
 * spent, minute by minute, so Lore can give each quest of a multi-quest job
 * what was spent while it was worked instead of a share of the time. Only
 * sums leave the machine, never the transcript.
 *
 * The transcript is `<home>/.claude/projects/<workspace, every other
 * character a dash>/<session>.jsonl`, with its subagents' beside it under
 * `<session>/subagents/`. Missing or unreadable: nothing, and Lore keeps the
 * time split.
 */
export const claudeUsageTimeline = async (
  home: string,
  dir: string,
  sessionId: string,
): Promise<JobUsageBucket[] | undefined> => {
  if (!/^[\w-]+$/.test(sessionId)) return undefined;
  const project = join(
    home,
    ".claude",
    "projects",
    dir.replace(/[^a-zA-Z0-9]/g, "-"),
  );
  const reader = new SessionUsageReader();
  const records: SessionUsageRecord[] = [];
  try {
    records.push(
      ...reader.claude(
        await readFile(join(project, `${sessionId}.jsonl`), "utf8"),
      ),
    );
  } catch {
    return undefined;
  }
  const subagents = join(project, sessionId, "subagents");
  const names = await readdir(subagents).catch(() => [] as string[]);
  for (const name of names.filter((it) => it.endsWith(".jsonl"))) {
    const text = await readFile(join(subagents, name), "utf8").catch(() => "");
    records.push(...reader.claude(text));
  }
  return bucketsOf(records);
};

/**
 * Records summed per model and minute, oldest first; a record with no time
 * is left out (Lore shares it with the rest). Past the cap, buckets widen
 * to whole multiples of a minute.
 */
export const bucketsOf = (
  records: SessionUsageRecord[],
): JobUsageBucket[] | undefined => {
  const timed = records.filter(
    (it) => it.at && Number.isFinite(Date.parse(it.at)),
  );
  if (timed.length === 0) return undefined;
  const times = timed.map((it) => Date.parse(it.at!));
  const span = Math.max(...times) - Math.min(...times);
  const models = new Set(timed.map((it) => it.model ?? "")).size;
  let width = 60_000;
  while ((span / width + 1) * models > MAX_USAGE_BUCKETS) width *= 2;
  const buckets = new Map<string, JobUsageBucket>();
  for (const [index, record] of timed.entries()) {
    const start = Math.floor(times[index]! / width) * width;
    const model = record.model ?? "";
    const key = `${start}|${model}`;
    const bucket = buckets.get(key) ?? {
      at: new Date(start).toISOString(),
      ...(model ? { model } : {}),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    bucket.inputTokens += record.inputTokens;
    bucket.outputTokens += record.outputTokens;
    bucket.cacheReadTokens += record.cacheReadTokens;
    bucket.cacheWriteTokens += record.cacheWriteTokens;
    buckets.set(key, bucket);
  }
  return [...buckets.values()]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, MAX_USAGE_BUCKETS);
};
