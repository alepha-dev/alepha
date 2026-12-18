import { AlephaError } from "alepha";
import type { ComponentType } from "react";

import type { ProjectResource } from "../../../api/schemas/projectResourceSchema.ts";
import type { ProjectRankSource } from "../helpers/projectRank.ts";

/**
 * The entries sections of Settings > General > Quests (#Q5174, #Q5574), as
 * each module registers them: Plan's trusted reporters (Feedback), Ship's
 * error trust, auto-resolve, ignore rules and alert threshold (Errors). Both
 * configure what comes into the project from outside, while each stays its
 * own module's code: a section is a component the module lends, never an
 * import across packages.
 */
export class SettingsEntriesRegistry {
  protected readonly entries: SettingsEntriesSection[] = [];

  public register(section: SettingsEntriesSection): void {
    if (this.entries.some((it) => it.key === section.key)) {
      throw new AlephaError(
        `Settings entries section '${section.key}' is registered twice`,
      );
    }
    this.entries.push(section);
    this.entries.sort((a, b) => a.order - b.order);
  }

  /**
   * The sections this project and this reader get, in order. Empty means
   * the Entries tab is not listed.
   */
  public sections(
    project: SettingsEntriesProject | undefined,
  ): SettingsEntriesSection[] {
    return this.entries.filter((it) => it.visible(project));
  }
}

export interface SettingsEntriesSection {
  key: string;
  /**
   * Position on the page, ascending: Feedback 10, Errors 20.
   */
  order: number;
  /**
   * The section's own gate: its capability, option and permission.
   */
  visible: (project: SettingsEntriesProject | undefined) => boolean;
  /**
   * The section, lent lazily (`lazyPart`), so the page loads only the
   * sections it shows.
   */
  component: ComponentType;
}

/**
 * The project as the shell holds it, with the reader's rank.
 */
export type SettingsEntriesProject = ProjectResource & ProjectRankSource;
