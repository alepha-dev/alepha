import { DURATION_PATTERN } from "@lore/core/machine";

/**
 * A duration as `config.json` writes it: a number and a unit, `30s`, `1m`,
 * `30m`, `2h`, `1d`. Plain numbers are not accepted: `"interval": 60` reads
 * as seconds to one person and milliseconds to the next.
 */
export { DURATION_PATTERN };

const UNITS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Milliseconds in a duration string, or undefined when it is not one. */
export function parseDuration(value: string): number | undefined {
  const match = DURATION_PATTERN.exec(value.trim());
  if (!match) {
    return undefined;
  }
  return Number(match[1]) * (UNITS[match[2] as string] as number);
}
