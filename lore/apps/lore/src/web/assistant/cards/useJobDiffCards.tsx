import {
  JobStepReader,
  type TraceEditCard,
  type TraceStepCard,
} from "@lore/core/schemas";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
  type JobChildCardStep,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useMemo } from "react";

import { JobCardFormat } from "./JobCardFormat.ts";
import { JobDiff, type JobDiffFile } from "./JobDiff.ts";
import JobDiffCard from "./JobDiffCard.tsx";

/**
 * One card: the steps that edited one file in a row, within one run of
 * tools, drawn under the last of them.
 */
interface DiffGroup {
  lastStepId: string;
  /**
   * Every step folded into the card, read back whole when it was cut.
   */
  stepIds: string[];
  jobId: string | undefined;
  run: number | undefined;
  file: JobDiffFile;
  /**
   * The step's card was past the message's budget: its path only.
   */
  noCounts: boolean;
  open: boolean;
}

/**
 * `JobChildCardRegistry` entry of the Diff card (#E245, #Q5766): each file
 * an Edit, MultiEdit or Write changed, consecutive edits to one file within
 * one run of tools (one folded trace) folded into one card. The latest file
 * of each run opens on its diff; the others are one line with their counts.
 * A failed edit changed nothing and draws no card.
 */
export const useJobDiffCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const sameProject = Boolean(project) && project!.id === context.projectId;
  const canReadJobs = sameProject && canInProject(project!, "machine:read");
  const canReadCode =
    sameProject &&
    hasCapability(project!, "build") &&
    canInProject(project!, "code:read");

  const groups = useMemo(() => {
    const byLastStep = new Map<string, DiffGroup>();
    let current:
      | {
          path: string;
          run: number | undefined;
          steps: JobChildCardStep[];
          cards: TraceEditCard[];
          cut: boolean;
        }
      | undefined;
    const flush = () => {
      if (!current) return;
      const last = current.steps[current.steps.length - 1]!;
      const file: JobDiffFile = current.cards.length
        ? JobDiff.file(current.cards)
        : {
            path: current.path,
            created: false,
            rewritten: false,
            edits: current.steps.length,
            added: 0,
            removed: 0,
            truncated: true,
            rows: [],
          };
      if (current.cut) file.truncated = true;
      byLastStep.set(last.id!, {
        lastStepId: last.id!,
        // The latest edits, when a run holds more than one read returns.
        stepIds: current.steps
          .slice(-JobStepReader.MAX_STEPS)
          .map((step) => step.id!),
        jobId: last.jobId,
        run: current.run,
        file,
        noCounts: current.cards.length === 0,
        open: false,
      });
      current = undefined;
    };
    for (const step of context.toolSteps) {
      if (!step.id || !["Edit", "MultiEdit", "Write"].includes(step.name)) {
        continue;
      }
      if (step.state === "failed" || step.state === "denied") continue;
      const card = step.card as TraceStepCard | undefined;
      const edit = card?.type === "edit" ? card : undefined;
      // A step past the budget kept its target: the path, maybe `#L…`.
      const path = edit?.path ?? step.detail?.replace(/#L[\d-]+$/, "");
      if (!path) continue;
      if (current && (current.path !== path || current.run !== step.run)) {
        flush();
      }
      current ??= { path, run: step.run, steps: [], cards: [], cut: false };
      current.steps.push(step);
      if (edit) current.cards.push(edit);
      else current.cut = true;
    }
    flush();
    // The latest file of each run that has a diff to show opens on it.
    const lastOfRun = new Map<number | undefined, DiffGroup>();
    for (const group of byLastStep.values()) {
      if (group.file.rows.length > 0) lastOfRun.set(group.run, group);
    }
    for (const group of lastOfRun.values()) group.open = true;
    return byLastStep;
  }, [context.toolSteps]);

  return {
    renderForStep: (step) => {
      const group = step.id ? groups.get(step.id) : undefined;
      if (!group) return null;
      const jobId = group.jobId ?? context.hostJobId;
      const repoPath = !group.file.path.startsWith("/");
      return (
        <JobDiffCard
          key={`${group.lastStepId}-${group.open}`}
          file={group.file}
          defaultOpen={group.open}
          noCounts={group.noCounts}
          {...(canReadCode && context.branch && repoPath
            ? {
                openHref: JobCardFormat.codeHref(
                  context.projectSlug,
                  context.branch,
                  group.file.path,
                ),
              }
            : {})}
          {...(context.openFile && repoPath
            ? { onOpen: () => context.openFile!(group.file.path) }
            : {})}
          {...(canReadJobs && jobId && group.file.truncated
            ? { full: { jobId, stepIds: group.stepIds } }
            : {})}
        />
      );
    },
    renderFallback: () => null,
  };
};
