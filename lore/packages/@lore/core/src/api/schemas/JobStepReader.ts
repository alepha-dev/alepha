import { type Infer, z } from "alepha";

import { TraceStepCards } from "./TraceStepCards.ts";
import { traceContentText } from "./traceStepNormalizer.ts";

/**
 * Bytes of text (edit hunks, or output) one step returns: past `rich`'s
 * 64 KB, which the response schema must allow explicitly.
 */
const JOB_STEP_TEXT_MAX = 256 * 1024;

/**
 * One tool step of an agent job read back out of its log whole (#Q5878):
 * what a job session's card left out. An edit's full hunks, a command's
 * full output, each bounded by {@link JobStepReader.TEXT_MAX}.
 */
export const jobStepFullSchema = z.object({
  id: z.text({ maxLength: 200 }),
  name: z.text({ maxLength: 200 }),
  failed: z.boolean().optional(),
  // Edit, MultiEdit, Write: the hunks, uncut up to the step's budget.
  path: z.text({ maxLength: 1000 }).optional(),
  created: z.boolean().optional(),
  rewritten: z.boolean().optional(),
  hunks: z
    .array(
      z.object({
        old: z.text({ size: "rich", maxLength: JOB_STEP_TEXT_MAX }),
        new: z.text({ size: "rich", maxLength: JOB_STEP_TEXT_MAX }),
      }),
    )
    .optional(),
  added: z.integer().min(0).optional(),
  removed: z.integer().min(0).optional(),
  edits: z.integer().min(0).optional(),
  // Every other tool: its result as text.
  output: z.text({ size: "rich", maxLength: JOB_STEP_TEXT_MAX }).optional(),
  // Past the budget all the same: the head was kept.
  truncated: z.boolean().optional(),
});

export type JobStepFull = Infer<typeof jobStepFullSchema>;

/**
 * Finds tool calls of a Claude Code `stream-json` log by their `tool_use`
 * id, and their results (#Q5878). Pure and browser-loadable, like
 * `AgentTranscript`. Only the lines that name one of the ids are parsed, so
 * a multi-megabyte log costs a string search, not a parse of every line.
 */
export class JobStepReader {
  /**
   * Bytes of text (edit hunks, or output) one step returns.
   */
  public static readonly TEXT_MAX = JOB_STEP_TEXT_MAX;
  /**
   * Bytes of text one read returns across its steps, well under the
   * response's 5 MB rule once JSON-escaped.
   */
  public static readonly TOTAL_MAX = 1024 * 1024;
  /**
   * Steps one read returns: a Diff card folds a run of edits to one file.
   */
  public static readonly MAX_STEPS = 200;
  /**
   * A `tool_use` id (`toolu_01...`): anything else would match lines it
   * does not name, and parse a whole log for nothing.
   */
  public static readonly ID = /^[A-Za-z0-9_-]{6,128}$/;

  public static read(log: string, ids: string[]): JobStepFull[] {
    const wanted = new Set(
      ids.filter((id) => JobStepReader.ID.test(id)).slice(0, this.MAX_STEPS),
    );
    const calls = new Map<
      string,
      { name: string; input: Record<string, unknown> }
    >();
    const results = new Map<string, { content: unknown; isError: boolean }>();
    let cwd: string | undefined;
    for (const line of JobStepReader.linesNaming(log, [
      ...wanted,
      '"subtype":"init"',
    ])) {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event?.type === "system" && event.subtype === "init") {
        if (typeof event.cwd === "string") cwd ??= event.cwd;
        continue;
      }
      const content = Array.isArray(event?.message?.content)
        ? event.message.content
        : [];
      for (const part of content) {
        if (part?.type === "tool_use" && wanted.has(String(part.id))) {
          calls.set(String(part.id), {
            name: String(part.name ?? "tool"),
            input:
              part.input && typeof part.input === "object" ? part.input : {},
          });
        } else if (
          part?.type === "tool_result" &&
          wanted.has(String(part.tool_use_id))
        ) {
          results.set(String(part.tool_use_id), {
            content: part.content,
            isError: part.is_error === true,
          });
        }
      }
    }
    const steps: JobStepFull[] = [];
    let left = JobStepReader.TOTAL_MAX;
    for (const id of wanted) {
      const budget = Math.min(JobStepReader.TEXT_MAX, left);
      const call = calls.get(id);
      if (!call) continue;
      const result = results.get(id);
      const resultText =
        result !== undefined ? traceContentText(result.content) : undefined;
      const failed = result?.isError === true ? { failed: true } : {};
      if (["Edit", "MultiEdit", "Write"].includes(call.name)) {
        const card = TraceStepCards.editCard(
          call.name,
          call.input,
          resultText,
          cwd,
          budget,
        );
        if (card) {
          const { type: _type, ...edit } = card;
          left -= card.hunks.reduce(
            (sum, hunk) =>
              sum +
              TraceStepCards.bytes(hunk.old) +
              TraceStepCards.bytes(hunk.new),
            0,
          );
          steps.push({ id, name: call.name, ...failed, ...edit });
          continue;
        }
      }
      const output = resultText ?? "";
      const cut = TraceStepCards.bytes(output) > budget;
      const kept = cut ? TraceStepCards.cutLines(output, budget) : output;
      left -= TraceStepCards.bytes(kept);
      steps.push({
        id,
        name: call.name,
        ...failed,
        output: kept,
        ...(cut ? { truncated: true } : {}),
      });
    }
    return steps;
  }

  /**
   * The whole lines of `log` that contain one of `needles`.
   */
  protected static linesNaming(log: string, needles: string[]): string[] {
    const starts = new Set<number>();
    for (const needle of needles) {
      let at = log.indexOf(needle);
      while (at >= 0) {
        starts.add(log.lastIndexOf("\n", at) + 1);
        at = log.indexOf(needle, at + needle.length);
      }
    }
    return [...starts]
      .sort((a, b) => a - b)
      .map((start) => {
        const end = log.indexOf("\n", start);
        return log.slice(start, end < 0 ? undefined : end);
      });
  }
}
