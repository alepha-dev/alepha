import type { HostJobResource } from "@lore/core/schemas";

import {
  argsText,
  jobPromptName,
} from "../web/app/components/host-jobs/jobText.ts";

/*
 * The card's words. English only: a view has no catalog, and it stands in a
 * conversation with an agent Lore speaks English to.
 */

/**
 * The prompt and what it is about, with the title of that thing apart. A
 * run of free text is named by its first words, from the tool's input: the
 * job holds them after Lore's own preamble.
 */
export const jobTitle = (
  job: Pick<HostJobResource, "prompt" | "args">,
  input: Record<string, unknown> | undefined,
): { name: string; about?: string } => {
  if (!job.prompt) {
    return { name: firstWords(input?.text) ?? "Agent run" };
  }
  const on = argsText({
    args: job.args?.map(({ title: _title, ...it }) => it),
  });
  const about = (job.args ?? [])
    .flatMap((it) => (it.title ? [it.title] : []))
    .join(", ");
  const name = jobPromptName(job.prompt);
  return {
    name: on ? `${name} on ${on}` : name,
    ...(about ? { about } : {}),
  };
};

const TITLE_MAX = 80;

const firstWords = (text: unknown): string | undefined => {
  const line =
    typeof text === "string"
      ? text
          .split("\n")
          .map((it) => it.trim())
          .find(Boolean)
      : undefined;
  if (!line || line.length <= TITLE_MAX) {
    return line;
  }
  return `${line.slice(0, TITLE_MAX).replace(/\s+\S*$/, "")}…`;
};

/**
 * `3 of 8 quests`.
 */
export const stepsText = (
  steps: NonNullable<HostJobResource["steps"]>,
): string => `${steps.done} of ${steps.total} ${steps.unit}s`;

/**
 * `About 60 to 90 min for the 5 quests left`: the time of the steps, never
 * of the whole job, whose checks and landing come after them.
 */
export const paceText = (
  pace: NonNullable<HostJobResource["pace"]>,
  unit: NonNullable<HostJobResource["steps"]>["unit"],
): string => {
  const left = pace.left === 1 ? unit : `${pace.left} ${unit}s`;
  return `About ${rangeText(pace.low, pace.high, "min", minutesText)} for the ${left} left`;
};

/**
 * `Usually 5 to 7 min`, from seconds.
 */
export const usualText = (
  usual: NonNullable<HostJobResource["usual"]>,
): string =>
  usual.low < 60
    ? `Usually ${shortText(usual.low)} to ${shortText(usual.high)}`
    : `Usually ${rangeText(tenths(usual.low), tenths(usual.high), "min", minutesText)}`;

const tenths = (seconds: number): number => Math.round(seconds / 6) / 10;

const shortText = (seconds: number): string =>
  seconds < 60 ? `${Math.round(seconds)} s` : `${tenths(seconds)} min`;

/**
 * The unit once while it is the same for both ends.
 */
const rangeText = (
  low: number,
  high: number,
  unit: string,
  text: (value: number) => string,
): string => {
  if (low === high) return text(low);
  return high < 120
    ? `${low} to ${high} ${unit}`
    : `${text(low)} to ${text(high)}`;
};

const minutesText = (minutes: number): string => {
  if (minutes < 120) return `${minutes} min`;
  const whole = Math.round(minutes);
  const rest = whole % 60;
  return `${Math.floor(whole / 60)} h${rest ? ` ${rest} min` : ""}`;
};
