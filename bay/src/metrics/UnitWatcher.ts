import { $inject } from "alepha";
import { ShellProvider } from "alepha/system";

import type { BayMode } from "../core/BayPaths.ts";

export interface UnitChange {
  unit: string;
  from: string;
  to: string;
}

export class UnitWatcher {
  /**
   * The state of systemd units, as `unit.changed` events report them:
   * `ActiveState` (`active`, `inactive`, `failed`, `activating`, ...), or
   * `not-found` when systemd does not know the unit.
   */
  public static readonly UNIT_NOT_FOUND = "not-found";

  /** systemd's characters, never a flag: the same rule Lore applies. */
  public static readonly UNIT_NAME = /^[A-Za-z0-9][A-Za-z0-9@._:\\-]{0,199}$/;

  protected readonly shell = $inject(ShellProvider);

  /** `ActiveState=failed\nLoadState=loaded` as one state. */
  public static parseUnitShow(text: string): string | undefined {
    const props: Record<string, string> = {};
    for (const line of text.split("\n")) {
      const at = line.indexOf("=");
      if (at > 0) props[line.slice(0, at)] = line.slice(at + 1).trim();
    }
    if (props.LoadState === "not-found") return UnitWatcher.UNIT_NOT_FOUND;
    return props.ActiveState || undefined;
  }

  /**
   * Compares the units' states now with the last ones seen. The first look at
   * a unit reports it only when it is already failed or missing (from
   * `unknown`): a healthy unit seen for the first time says nothing.
   */
  public static unitChanges(
    previous: Record<string, string>,
    current: Record<string, string>,
  ): UnitChange[] {
    const changes: UnitChange[] = [];
    for (const [unit, to] of Object.entries(current)) {
      const from = previous[unit];
      if (from === undefined) {
        if (to === "failed" || to === UnitWatcher.UNIT_NOT_FOUND) {
          changes.push({ unit, from: "unknown", to });
        }
        continue;
      }
      if (from !== to) changes.push({ unit, from, to });
    }
    return changes;
  }

  /** The units to watch, as Lore sends them: a bare name is a `.service`. */
  public units(configured: string[]): string[] {
    return [
      ...new Set(
        configured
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
      if (!UnitWatcher.UNIT_NAME.test(unit)) continue;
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
      const state = UnitWatcher.parseUnitShow(result.stdout);
      if (state) states[unit] = state;
    }
    return states;
  }
}
