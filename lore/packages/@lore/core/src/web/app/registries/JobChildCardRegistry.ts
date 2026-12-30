import { AlephaError } from "alepha";
import type { ReactNode } from "react";

import type { AgentRunPending } from "../../../api/schemas/agentRunPendingSchema.ts";
import type { TraceStepCard } from "../../../api/schemas/TraceStepCards.ts";
import type { TraceStepKind } from "../../../api/schemas/traceStepNormalizer.ts";

/**
 * One tool step passed to `JobChildCardRegistry` providers for anchoring
 * inline child cards directly beneath a matching tool call (e.g. `ci_run`).
 */
export interface JobChildCardStep {
  id?: string;
  name: string;
  state: "running" | "done" | "failed" | "denied";
  /**
   * Its command goes on in the background (#Q6540).
   */
  background?: boolean;
  detail?: string;
  result?: string;
  summary?: string;
  startedAt?: string;
  kind?: TraceStepKind;
  durationMs?: number;
  /**
   * The stored preview (`result`) is the cut head or tail of the output.
   */
  previewTruncated?: boolean;
  /**
   * The step's typed card payload (#E245, #Q5774), computed on the server
   * for Claude Code steps: absent for an ACP harness, a tool without a
   * card, or a step past the message's card budget, which keep their trace
   * line.
   */
  card?: TraceStepCard;
  jobUrl?: string;
  /**
   * The `host_jobs.id` of the turn that ran the step, when known.
   */
  jobId?: string;
  /**
   * The question an `ask` step holds (#Q5764): its answer message's
   * `agentRun.pending`, on the last `ask` step of that answer.
   */
  pending?: AgentRunPending & { messageId: string };
  /**
   * The run of consecutive tool calls (one folded trace) the step belongs
   * to, counted from 0 down the session.
   */
  run?: number;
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
  /**
   * The branch the job works on (`input.source.branch`), when it has one:
   * cards link the files they name at it.
   */
  branch?: string;
  /**
   * The session's workspace, when known: its Bay workspace name
   * (`chat-<id>`) or an absolute root. A step's path under it is the same
   * file as the path relative to it.
   */
  workspace?: string;
  /**
   * The number of the quest the job works (its subject, or the quest its key
   * is pinned to), when it works one.
   */
  questNumber?: number;
  /**
   * The session's room (`chat_rooms.id`).
   */
  roomId?: string;
  /**
   * The viewer may steer or resume the job (`canSteer`): answers its
   * questions.
   */
  canSteer?: boolean;
  /**
   * Opens the trace holding a step and scrolls it into view (#Q5809): how
   * a card points at another one, a summary at the cards it counts.
   */
  focusStep?: (stepId: string) => void;
  /**
   * Opens a repository file the job changed beside the conversation (#Q6154).
   * Absent when the viewer cannot read the code, or Lore does not host it.
   */
  openFile?: (path: string) => void;
}

/**
 * Where a step's card draws: under its folded trace, or beside the step once
 * the trace is open.
 */
export interface JobChildCardPlacement {
  folded: boolean;
}

/**
 * Renderer functions returned by a `JobChildCardEntry`'s hook.
 */
export interface JobChildCardRenderer {
  /**
   * Renders inline card(s) anchored beneath `step`, or `null` when none match.
   * `folded` is true while the step's trace is one line: a card worth seeing
   * only beside its step (a command that succeeded) returns `null` then, so a
   * long run of routine calls stays one line (#Q5800).
   */
  renderForStep: (
    step: JobChildCardStep,
    context: JobChildCardPlacement,
  ) => ReactNode;
  /**
   * Renders unmatched child cards in timestamp order after the stream rows.
   */
  renderFallback: () => ReactNode;
}

export interface JobChildCardEntry {
  key: string;
  order: number;
  /**
   * Also draws in a plain conversation with a bot, which no job backs: its
   * `hostJobId` is empty then. Off, it is only given the steps of a job's
   * session.
   */
  conversations?: boolean;
  /**
   * A HOOK called by the `Job` Agent Session view for each registered entry
   * (e.g. core's cards of the CI runs a job starts).
   */
  useCards: (context: JobChildCardContext) => JobChildCardRenderer;
}

/**
 * Registry of inline child cards rendered inside `Job` Agent Sessions (#E236,
 * #Q5599), following `ResourceRailRegistry` and `ProjectStatusBarRegistry`:
 * `@lore/build` registers its commit cards from `BuildShell` without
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
