import { AlephaError } from "alepha";
import type { ReactNode } from "react";

/**
 * One tool step passed to `JobChildCardRegistry` providers for anchoring
 * inline child cards directly beneath a matching tool call (e.g. `ci_run`).
 */
export interface JobChildCardStep {
  id?: string;
  name: string;
  state: "running" | "done" | "failed" | "denied";
  detail?: string;
  result?: string;
  summary?: string;
  startedAt?: string;
}

/**
 * Context handed by `AgentsPage` to every registered `JobChildCardEntry` hook
 * when displaying a `Job` Agent Session (#E236, #Q5599).
 */
export interface JobChildCardContext {
  projectId: number;
  projectSlug: string;
  /**
   * Latest backing `host_jobs.id` of the `Job` session.
   */
  hostJobId: string;
  /**
   * All backing `host_jobs.id` values across resumed turns of the session.
   */
  hostJobIds: string[];
  /**
   * True while the backing `Job` session is actively queued or running.
   */
  running: boolean;
  /**
   * Tool steps currently rendered in the session stream.
   */
  toolSteps: ReadonlyArray<JobChildCardStep>;
}

/**
 * Renderer functions returned by a `JobChildCardEntry`'s hook.
 */
export interface JobChildCardRenderer {
  /**
   * Renders inline card(s) anchored beneath `step`, or `null` when none match.
   */
  renderForStep: (step: JobChildCardStep) => ReactNode;
  /**
   * Renders unmatched child cards in timestamp order after the stream rows.
   */
  renderFallback: () => ReactNode;
}

export interface JobChildCardEntry {
  key: string;
  order: number;
  /**
   * A HOOK called by the `Job` Agent Session view for each registered entry
   * (e.g. `@lore/build` rendering expandable child `kind: "ci"` step cards).
   */
  useCards: (context: JobChildCardContext) => JobChildCardRenderer;
}

/**
 * Registry of inline child cards rendered inside `Job` Agent Sessions (#E236,
 * #Q5599), following `ResourceRailRegistry` and `ProjectStatusBarRegistry`:
 * `@lore/build` registers its child CI card renderer from `BuildShell` without
 * introducing any cross-package import between `@lore/build` and `@lore/chat`.
 *
 * Frozen once first read: every shell registers at boot from its constructor.
 */
export class JobChildCardRegistry {
  protected readonly items: JobChildCardEntry[] = [];
  protected frozen = false;

  public register(entry: JobChildCardEntry): void {
    if (this.frozen) {
      throw new AlephaError(
        `Job child card '${entry.key}' registered after the registry was first read`,
      );
    }
    if (this.items.some((it) => it.key === entry.key)) {
      throw new AlephaError(
        `Job child card '${entry.key}' is registered twice`,
      );
    }
    this.items.push(entry);
    this.items.sort((a, b) => a.order - b.order);
  }

  /**
   * Registered entries in ascending `order`.
   */
  public entries(): ReadonlyArray<JobChildCardEntry> {
    this.frozen = true;
    return this.items;
  }
}
