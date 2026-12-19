/**
 * Parses Bay's `::group::<idx>:<name>` / `::endgroup::<idx>:<exitCode>:<durationMs>`
 * markers and nested `::substep::start:<name>` / `::substep::end:<exitCode>:<durationMs>`
 * markers (emitted by Alepha's `Runner` when `LORE_CI=1`) from a CI job's
 * chronologically merged `stdout` stream into collapsible step blocks
 * (#E231, #Q5508, #Q5708).
 */
export interface ParsedCiLogSubStep {
  index: number;
  name: string;
  lines: string[];
  status: "running" | "succeeded" | "failed";
  exitCode: number | null;
  durationMs: number | null;
}

export interface ParsedCiLogStep {
  index: number;
  name: string;
  lines: string[];
  subSteps?: ParsedCiLogSubStep[];
  status: "running" | "succeeded" | "failed";
  exitCode: number | null;
  durationMs: number | null;
}

const GROUP_START = /^::group::(\d+):(.*)$/;
const GROUP_END = /^::endgroup::(\d+):(-?\d+):(\d+)$/;
const SUBSTEP_START = /^::substep::start:(.*)$/;
const SUBSTEP_END = /^::substep::end:(-?\d+):(\d+)$/;

export function parseCiStepLogs(stdout: string): {
  preamble: string[];
  steps: ParsedCiLogStep[];
} {
  if (!stdout) {
    return { preamble: [], steps: [] };
  }

  const preamble: string[] = [];
  const steps: ParsedCiLogStep[] = [];
  let current: ParsedCiLogStep | undefined;
  let currentSubStep: ParsedCiLogSubStep | undefined;

  const rawLines = stdout.split(/\r?\n/);
  // Drop a trailing empty element produced by a final newline.
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  for (const line of rawLines) {
    const startMatch = GROUP_START.exec(line);
    if (startMatch) {
      currentSubStep = undefined;
      current = {
        index: Number(startMatch[1]),
        name: startMatch[2] || `Step ${Number(startMatch[1]) + 1}`,
        lines: [],
        status: "running",
        exitCode: null,
        durationMs: null,
      };
      steps.push(current);
      continue;
    }

    const endMatch = GROUP_END.exec(line);
    if (endMatch && current && Number(endMatch[1]) === current.index) {
      const exitCode = Number(endMatch[2]);
      const durationMs = Number(endMatch[3]);
      if (currentSubStep && currentSubStep.status === "running") {
        currentSubStep.exitCode = exitCode;
        currentSubStep.status = exitCode === 0 ? "succeeded" : "failed";
      }
      currentSubStep = undefined;
      current.exitCode = exitCode;
      current.durationMs = durationMs;
      current.status = exitCode === 0 ? "succeeded" : "failed";
      current = undefined;
      continue;
    }

    if (current) {
      const subStartMatch = SUBSTEP_START.exec(line);
      if (subStartMatch) {
        current.subSteps ??= [];
        currentSubStep = {
          index: current.subSteps.length,
          name: subStartMatch[1] || `Task ${current.subSteps.length + 1}`,
          lines: [],
          status: "running",
          exitCode: null,
          durationMs: null,
        };
        current.subSteps.push(currentSubStep);
        continue;
      }

      const subEndMatch = SUBSTEP_END.exec(line);
      if (subEndMatch && currentSubStep) {
        const exitCode = Number(subEndMatch[1]);
        const durationMs = Number(subEndMatch[2]);
        currentSubStep.exitCode = exitCode;
        currentSubStep.durationMs = durationMs;
        currentSubStep.status = exitCode === 0 ? "succeeded" : "failed";
        currentSubStep = undefined;
        continue;
      }

      if (currentSubStep) {
        currentSubStep.lines.push(line);
      } else {
        current.lines.push(line);
      }
    } else {
      preamble.push(line);
    }
  }

  return { preamble, steps };
}

/**
 * Formats a duration in milliseconds into a concise human string (`120ms`,
 * `4.2s`, `2m 15s`).
 */
export function formatCiDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) {
    return "—";
  }
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}
