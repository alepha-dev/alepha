import { AlephaError } from "alepha";
import type { ComponentType } from "react";

/**
 * Status-bar contributions rendered in the project footer (#Q5518): the right
 * ones on a phone too, the left ones on desktop only (#Q5842, #Q6832).
 *
 * Core owns the bar and its core segments (PRs, agent quota, machines,
 * coverage); feature modules (`@lore/plan` for active release, `@lore/ship`
 * for app health) register their own segments here at boot from their shell
 * services without core importing any feature package.
 *
 * Each registered component returns `null` when it has nothing to show, and
 * sets `data-status-bar-item` on its root element when visible so the bar
 * auto-hides whenever every segment is empty.
 */
export class ProjectStatusBarRegistry {
  protected readonly entries: ProjectStatusBarContribution[] = [];

  public register(entry: ProjectStatusBarContribution): void {
    if (this.entries.some((it) => it.key === entry.key)) {
      throw new AlephaError(
        `Project status bar item '${entry.key}' is registered twice`,
      );
    }
    this.entries.push(entry);
    this.entries.sort((a, b) => a.order - b.order);
  }

  public items(side: ProjectStatusBarSide): ProjectStatusBarContribution[] {
    return this.entries.filter((it) => it.side === side);
  }
}

export type ProjectStatusBarSide = "left" | "right";

export interface ProjectStatusBarContribution {
  key: string;
  side: ProjectStatusBarSide;
  order: number;
  component: ComponentType;
}
