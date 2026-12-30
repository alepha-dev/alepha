/**
 * A step or a task as its job's log tells it.
 */
export interface CiLogEntry {
  name: string;
  /**
   * Absent while it runs.
   */
  exitCode?: number;
  ms?: number;
  lines: string[];
}

export interface CiLogStep extends CiLogEntry {
  index: number;
  tasks: CiLogEntry[];
}

/**
 * Reads the steps of a CI job from its log as it grows (#E266): Bay writes
 * `::group::` around a step, and Alepha's runner `::substep::` around a task
 * of it. Text may be cut anywhere, and only the last lines are kept.
 */
export class CiLogFold {
  /**
   * How many of a step's last lines are kept.
   */
  public static readonly KEEP_LINES = 400;

  /**
   * Where a line is cut.
   */
  public static readonly LINE_CHARS = 1_000;

  protected static readonly GROUP_START = /^::group::(\d+):(.*)$/;
  protected static readonly GROUP_END = /^::endgroup::(\d+):(-?\d+):(\d+)$/;
  protected static readonly TASK_START = /^::substep::start:(.*)$/;
  protected static readonly TASK_END = /^::substep::end:(-?\d+):(\d+)$/;
  // The escape character itself is what a terminal's colours begin with.
  protected static readonly ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

  public readonly steps: CiLogStep[] = [];

  protected rest = "";
  protected step?: CiLogStep;
  protected task?: CiLogEntry;

  public push(text: string): void {
    if (!text) return;
    const lines = (this.rest + text).split("\n");
    this.rest = lines.pop() ?? "";
    for (const line of lines) this.line(line.replace(/\r$/, ""));
  }

  protected line(line: string): void {
    const start = CiLogFold.GROUP_START.exec(line);
    if (start) {
      this.task = undefined;
      this.step = {
        index: Number(start[1]),
        name: start[2] || `Step ${Number(start[1]) + 1}`,
        lines: [],
        tasks: [],
      };
      this.steps.push(this.step);
      return;
    }
    if (!this.step) return;

    const end = CiLogFold.GROUP_END.exec(line);
    if (end && Number(end[1]) === this.step.index) {
      const exitCode = Number(end[2]);
      // A task the step died in ends with it.
      if (this.task) this.task.exitCode = exitCode;
      this.step.exitCode = exitCode;
      this.step.ms = Number(end[3]);
      this.task = undefined;
      this.step = undefined;
      return;
    }
    const taskStart = CiLogFold.TASK_START.exec(line);
    if (taskStart) {
      this.task = {
        name: taskStart[1] || `Task ${this.step.tasks.length + 1}`,
        lines: [],
      };
      this.step.tasks.push(this.task);
      return;
    }
    const taskEnd = CiLogFold.TASK_END.exec(line);
    if (taskEnd) {
      if (this.task) {
        this.task.exitCode = Number(taskEnd[1]);
        this.task.ms = Number(taskEnd[2]);
        this.task = undefined;
      }
      return;
    }
    const text = line.replace(CiLogFold.ANSI, "").trimEnd();
    if (!text) return;
    const kept = (this.task ?? this.step).lines;
    kept.push(text.slice(0, CiLogFold.LINE_CHARS));
    if (kept.length > CiLogFold.KEEP_LINES) kept.shift();
  }
}
