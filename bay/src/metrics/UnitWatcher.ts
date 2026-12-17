import { $inject } from "alepha";
import { ShellProvider } from "alepha/system";

import { ConfigStore } from "../config/ConfigStore.ts";
import type { BayMode } from "../core/BayPaths.ts";

/**
 * The state of systemd units, as `unit.changed` events report them:
 * `ActiveState` (`active`, `inactive`, `failed`, `activating`, ...), or
 * `not-found` when systemd does not know the unit.
 */
export const UNIT_NOT_FOUND = "not-found";

/** systemd's characters, never a flag: the same rule Lore applies. */
export const UNIT_NAME = /^[A-Za-z0-9][A-Za-z0-9@._:\\-]{0,199}$/;

/** `ActiveState=failed\nLoadState=loaded` as one state. */
export const parseUnitShow = (text: string): string | undefined => {
  const props: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) props[line.slice(0, at)] = line.slice(at + 1).trim();
  }
  if (props.LoadState === "not-found") return UNIT_NOT_FOUND;
  return props.ActiveState || undefined;
};

export interface UnitChange {
  unit: string;
  from: string;
  to: string;
}

/**
 * Compares the units' states now with the last ones seen. The first look at
 * a unit reports it only when it is already failed or missing (from
 * `unknown`): a healthy unit seen for the first time says nothing.
 */
export const unitChanges = (
  previous: Record<string, string>,
  current: Record<string, string>,
): UnitChange[] => {
  const changes: UnitChange[] = [];
  for (const [unit, to] of Object.entries(current)) {
    const from = previous[unit];
    if (from === undefined) {
      if (to === "failed" || to === UNIT_NOT_FOUND) {
        changes.push({ unit, from: "unknown", to });
      }
      continue;
    }
    if (from !== to) changes.push({ unit, from, to });
  }
  return changes;
};

export class UnitWatcher {
  protected readonly config = $inject(ConfigStore);
  protected readonly shell = $inject(ShellProvider);

  /** The units to watch, as Lore sends them: a bare name is a `.service`. */
  public units(): string[] {
    return [
      ...new Set(
        this.config.current.metrics.units
          .map((it) => it.trim())
          .filter(Boolean)
          .map((it) => (it.includes(".") ? it : `${it}.service`)),
      ),
    ];
  }

  /** Read each unit's state with `systemctl show`. */
  public async read(
    units: string[],
    mode: BayMode,
  ): Promise<Record<string, string>> {
    const states: Record<string, string> = {};
    for (const unit of units) {
      if (!UNIT_NAME.test(unit)) continue;
      const result = await this.shell.capture([
        "systemctl",
        ...(mode === "user" ? ["--user"] : []),
        "show",
        "-p",
        "ActiveState",
        "-p",
        "LoadState",
        "--",
        unit,
      ]);
      if (result.exitCode !== 0) continue;
      const state = parseUnitShow(result.stdout);
      if (state) states[unit] = state;
    }
    return states;
  }
}
