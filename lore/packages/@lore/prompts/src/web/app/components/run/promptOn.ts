import { PROMPT_WEEKDAYS } from "@lore/core/schemas";

/**
 * When a prompt runs, as the trigger form's controls hold it (#Q4581): a
 * choice of when, the events, and a schedule, read from and written back to
 * the one `on` word the API, the CLI and MCP take (`manual`,
 * `event:<key>[,<key>]`, `hourly`, `6h`, `daily@<h>`, `weekly@<day>@<h>`,
 * or an event part and a schedule part joined by a comma). `text` is a word
 * written by hand that the controls do not express, kept as written.
 */
export interface PromptOnFields {
  when: PromptOnWhen;
  events: string[];
  schedule: PromptOnSchedule;
  hour: string;
  weekday: string;
  raw: string;
}

export type PromptOnWhen = "manual" | "events" | "schedule" | "both" | "text";

export type PromptOnSchedule = "hourly" | "6h" | "daily" | "weekly";

export const PROMPT_ON_WHENS: readonly PromptOnWhen[] = [
  "manual",
  "events",
  "schedule",
  "both",
  "text",
];

export const PROMPT_ON_SCHEDULES: readonly PromptOnSchedule[] = [
  "hourly",
  "6h",
  "daily",
  "weekly",
];

/**
 * Reads `on` into the controls, as the server's `parseOn` reads it. A word
 * it cannot read (two schedules, an hour past 23, an unknown part) opens as
 * `text`, with the word in `raw`, so nothing written through the CLI is
 * lost or rewritten by opening the form.
 */
export const readPromptOn = (on: string): PromptOnFields => {
  const value = on.trim();
  const fields: PromptOnFields = {
    when: "manual",
    events: [],
    schedule: "daily",
    hour: "7",
    weekday: "mon",
    raw: value || "manual",
  };
  if (value === "" || value === "manual") return fields;
  const asText = (): PromptOnFields => ({ ...fields, when: "text" });
  let scheduled = false;
  let inEvents = false;
  for (const raw of value.split(",")) {
    const part = raw.trim();
    if (!part) continue;
    if (part === "hourly" || part === "6h") {
      if (scheduled) return asText();
      scheduled = true;
      inEvents = false;
      fields.schedule = part;
      continue;
    }
    const daily = /^daily@(\d{1,2})$/.exec(part);
    const weekly = /^weekly@([a-z]{3})@(\d{1,2})$/.exec(part);
    if (daily || weekly) {
      const hour = Number((daily ?? weekly)![daily ? 1 : 2]);
      if (scheduled || hour > 23) return asText();
      if (
        weekly &&
        !(PROMPT_WEEKDAYS as readonly string[]).includes(weekly[1]!)
      ) {
        return asText();
      }
      scheduled = true;
      inEvents = false;
      fields.schedule = daily ? "daily" : "weekly";
      fields.hour = String(hour);
      if (weekly) fields.weekday = weekly[1]!;
      continue;
    }
    if (part.startsWith("event:")) {
      inEvents = true;
      const key = part.slice("event:".length).trim();
      if (key) fields.events.push(key);
      continue;
    }
    if (inEvents) {
      fields.events.push(part);
      continue;
    }
    return asText();
  }
  const evented = fields.events.length > 0;
  fields.when =
    evented && scheduled
      ? "both"
      : evented
        ? "events"
        : scheduled
          ? "schedule"
          : "manual";
  return fields;
};

/**
 * Writes the controls back as the `on` word, in the order the server writes
 * it (events, then the schedule). A `text` choice sends the word as typed.
 */
export const writePromptOn = (fields: PromptOnFields): string => {
  if (fields.when === "manual") return "manual";
  if (fields.when === "text") return fields.raw.trim() || "manual";
  const parts: string[] = [];
  if (fields.when !== "schedule" && fields.events.length) {
    parts.push(`event:${fields.events.join(",")}`);
  }
  if (fields.when !== "events") {
    const hour = Number(fields.hour) || 0;
    parts.push(
      fields.schedule === "daily"
        ? `daily@${hour}`
        : fields.schedule === "weekly"
          ? `weekly@${fields.weekday}@${hour}`
          : fields.schedule,
    );
  }
  return parts.join(",") || "manual";
};
