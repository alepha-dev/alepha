import type { ChatMessageResource } from "@lore/chat/schemas";
import type { TraceEditCard, TraceStepCard } from "@lore/core/schemas";

import { normalizeTouchedFilePath } from "../assistantTouchedFiles.ts";
import { JobDiff } from "../cards/JobDiff.ts";

/**
 * One step of a session that read or edited a file.
 */
export interface SessionFileStep {
  id?: string;
  /**
   * The job that ran it, whose log keeps it whole.
   */
  jobId?: string;
  kind: "read" | "edit";
  path: string;
  /**
   * The first line it read.
   */
  line?: number;
  /**
   * What an edit changed. Absent when the step kept no card: a step past its
   * message's budget, or a harness Lore draws no card for.
   */
  card?: TraceEditCard;
}

/**
 * Every file step of a session that ended well, in order: a call that failed
 * read and changed nothing.
 */
export const sessionFileSteps = (
  messages: ChatMessageResource[],
  workspace?: string,
): SessionFileStep[] => {
  const steps: SessionFileStep[] = [];
  for (const message of messages) {
    const run = message.agentRun;
    for (const step of run?.tools ?? []) {
      if (step.kind !== "read" && step.kind !== "edit") continue;
      if (step.state === "failed") continue;
      const stored = step.card as TraceStepCard | undefined;
      const card = stored?.type === "edit" ? stored : undefined;
      const target = card?.path ?? step.target;
      const path = target && normalizeTouchedFilePath(target, workspace);
      if (!path) continue;
      const line = lineOf(step.target);
      steps.push({
        kind: step.kind,
        path,
        ...(step.id ? { id: step.id } : {}),
        ...(run?.jobId ? { jobId: run.jobId } : {}),
        ...(line ? { line } : {}),
        ...(card ? { card } : {}),
      });
    }
  }
  return steps;
};

/**
 * The lines a session added to a file and removed from it, `undefined` when
 * an edit kept no count.
 */
export const sessionFileDelta = (
  steps: ReadonlyArray<SessionFileStep>,
  path: string,
): { additions: number; deletions: number } | undefined => {
  const cards: TraceEditCard[] = [];
  for (const step of steps) {
    if (step.kind !== "edit" || step.path !== path) continue;
    if (!step.card) return undefined;
    cards.push(step.card);
  }
  if (!cards.length) return undefined;
  // Counted as the thread's own cards count them.
  const { added, removed } = JobDiff.file(cards);
  return { additions: added, deletions: removed };
};

/**
 * The file a step of the thread names, and the first line it read.
 */
export const sessionFilePath = (
  step: { kind?: string; detail?: string },
  session?: { workspace?: string },
): { path: string; line?: number } | undefined => {
  if (step.kind && step.kind !== "read" && step.kind !== "edit") {
    return undefined;
  }
  const path =
    step.detail && normalizeTouchedFilePath(step.detail, session?.workspace);
  const line = lineOf(step.detail);
  return path ? { path, ...(line ? { line } : {}) } : undefined;
};

/**
 * The first line of a target's range, `src/a.ts#L10-20`.
 */
const lineOf = (target: string | undefined): number | undefined => {
  const line = /#L(\d+)/i.exec(target ?? "")?.[1];
  return line ? Number(line) : undefined;
};
