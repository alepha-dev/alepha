import { stripMcpLorePrefix } from "./chatToolSummary.ts";
import { LiveJson } from "./LiveJson.ts";
import { TestOutputParsers } from "./TestOutputParsers.ts";
import { TraceRuns } from "./TraceRuns.ts";
import type { TraceRun } from "./traceRunSchema.ts";
import { traceContentText } from "./traceStepNormalizer.ts";

/**
 * One edit of an `edit` card: the text an Edit replaced and its replacement
 * (a Write is one hunk whose `old` is empty).
 */
export interface TraceCardHunk {
  old: string;
  new: string;
}

/**
 * Edit, MultiEdit and Write (#Q5774, rendered by the Diff card #Q5766).
 */
export interface TraceEditCard {
  type: "edit";
  path: string;
  /**
   * Write's result said it created the file.
   */
  created?: boolean;
  /**
   * Write replaced a file that existed: its old content is not in the call.
   */
  rewritten?: boolean;
  hunks: TraceCardHunk[];
  /**
   * Line counts over the full text, kept when the hunks are cut.
   */
  added: number;
  removed: number;
  edits: number;
  truncated?: boolean;
}

/**
 * The fields every Bash card carries (#Q5767).
 */
export interface TraceShellFields {
  command: string;
  /**
   * 0 on success, read from the failed result's `Exit code N` line, absent
   * when unknown (a refused call, a running one).
   */
  exitCode?: number;
  /**
   * The last lines of the output (at most `TraceStepCards.TAIL_LINES`).
   */
  outputTail: string[];
  outputLines: number;
  /**
   * What the command said of itself while it ran (#Q6543): the steps of its
   * checks and its tests. Its card is then the live one.
   */
  run?: TraceRun;
}

export interface TraceShellCard extends TraceShellFields {
  type: "shell";
}

/**
 * One failing test of a `tests` card (#Q5768).
 */
export interface TraceTestFailure {
  name: string;
  /**
   * As the runner printed it, made relative to the job's checkout when it
   * can be (`TraceStepCards.repoPath`).
   */
  file?: string;
  line?: number;
  /**
   * The Vitest project (`|@lore/chat|`) whose root `file` is relative to:
   * the path is then not the repository's.
   */
  project?: string;
  message?: string;
}

export interface TraceTestsCard extends TraceShellFields {
  type: "tests";
  passed: number;
  failed: number;
  skipped: number;
  files?: number;
  filesFailed?: number;
  /**
   * At most `TraceStepCards.MAX_FAILURES`; `failed` says how many there were.
   */
  failures: TraceTestFailure[];
}

export interface TraceGitCommit {
  sha?: string;
  message?: string;
}

export interface TraceGitCard extends TraceShellFields {
  type: "git";
  commits: TraceGitCommit[];
  branch?: string;
  remote?: string;
  remoteRef?: string;
  /**
   * The call ran `git push` and it did not fail.
   */
  pushed: boolean;
}

export interface TraceTodoItem {
  content: string;
  status: string;
  activeForm?: string;
}

/**
 * TodoWrite (`todos`, the whole list) or one call of the `TaskCreate` /
 * `TaskUpdate` family (`task`, one change to fold into the list).
 */
export interface TraceTodoCard {
  type: "todo";
  todos?: TraceTodoItem[];
  task?: {
    id?: string;
    content?: string;
    activeForm?: string;
    status?: string;
  };
}

export interface TraceLoreCard {
  type: "lore";
  /**
   * The tool, `mcp__lore__` stripped (`quest_complete`).
   */
  tool: string;
  entity: "quest" | "folio" | "epic";
  /**
   * The project the call named, by id: a number means nothing in another one.
   */
  project?: number;
  number?: number;
  title?: string;
  /**
   * The status the call set, by its real name (`in_progress`, `landing`).
   */
  status?: string;
  tags?: string[];
  objective?: { id: number; title?: string; completed: boolean };
  objectivesDone?: number;
  objectivesTotal?: number;
  created?: boolean;
  area?: string;
  priority?: string;
  size?: number;
  /**
   * The start of its text, as plain words: a description, a folio's content,
   * a comment.
   */
  excerpt?: string;
  /**
   * The titles of the objectives the call wrote.
   */
  objectives?: string[];
  /**
   * What an update changed, one entry a field.
   */
  changes?: TraceLoreChange[];
  /**
   * Why Lore refused the call.
   */
  error?: string;
  /**
   * The call is still being written by the agent (#Q6590): nothing exists
   * yet.
   */
  writing?: TraceLoreWriting;
}

/**
 * One field an update changed. `from` and `to` are what a reader sees, a
 * label rather than an id; `added` and `removed` count lines of a text, or
 * objectives. While the agent writes, only what the call carries is known.
 */
export interface TraceLoreChange {
  field: string;
  from?: string;
  to?: string;
  added?: number;
  removed?: number;
}

/**
 * Where the agent is in a call it writes.
 */
export interface TraceLoreWriting {
  at: "title" | "text" | "objectives" | "fields";
  /**
   * The end of the text written so far, and the length of the whole of it: a
   * page draws the letters it has not shown yet, and nothing carries the
   * same long text again and again.
   */
  tail?: string;
  length?: number;
}

/**
 * The card payload of one tool step (#E245, #Q5774). Stored as
 * `traceStepCardSchema`, a tagged object.
 */
export type TraceStepCard =
  | TraceEditCard
  | TraceShellCard
  | TraceTestsCard
  | TraceGitCard
  | TraceTodoCard
  | TraceLoreCard;

/**
 * Builds the bounded, typed card payload of a Claude Code `stream-json` tool
 * step from its call's input and its full result (#E245, #Q5774), and keeps
 * a message's cards under their own budget. Pure and browser-loadable, like
 * `AgentTranscript`. An ACP harness gets no card: its steps keep the trace
 * line.
 */
export class TraceStepCards {
  /**
   * Bytes of edit text (old and new, all hunks) one step keeps.
   */
  public static readonly EDIT_TEXT_MAX = 4 * 1024;
  /**
   * Bytes of card JSON one message keeps, apart from the preview budget.
   */
  public static readonly MESSAGE_BUDGET = 64 * 1024;
  public static readonly COMMAND_MAX = 2048;
  public static readonly TAIL_LINES = 8;
  public static readonly LINE_MAX = 400;
  public static readonly MAX_FAILURES = 5;
  public static readonly FAILURE_MESSAGE_MAX = 600;
  public static readonly MAX_TODOS = 50;
  public static readonly MAX_COMMITS = 20;
  public static readonly EXCERPT_MAX = 400;
  public static readonly MAX_OBJECTIVES = 20;
  public static readonly OBJECTIVE_MAX = 300;
  public static readonly MAX_CHANGES = 12;
  public static readonly CHANGE_MAX = 200;
  /**
   * How much of the end of a text being written its card carries: what fits
   * the card's few lines, and what one flush adds.
   */
  public static readonly WRITING_TAIL = 1200;

  /**
   * Lore's own calls long enough to be shown while the agent writes them.
   */
  public static readonly LORE_WRITTEN =
    /^mcp__lore__(quest|folio|epic)_(create|update)$/;

  /**
   * The fields too long for a line: their card says that they changed.
   */
  protected static readonly LORE_LONG = new Set([
    "description",
    "summary",
    "completionMessage",
    "objectives",
  ]);

  /**
   * The inputs an update may change, by the name its card gives the field.
   */
  protected static readonly LORE_FIELDS: Record<string, string> = {
    title: "title",
    area: "area",
    priority: "priority",
    size: "size",
    dueAt: "dueAt",
    tags: "tags",
    epic_number: "epic",
    release_tag: "release",
    objectives: "objectives",
    description: "description",
    content: "description",
    summary: "summary",
    completionMessage: "completionMessage",
  };

  /**
   * Lore's own write tools that carry a card, by entity. Reads (`*_get`,
   * `*_list`, ...) and every other tool keep the trace line.
   */
  public static readonly LORE_READ_SUFFIX =
    /_(get|list|search|history|tags|context|info|status|logs|catalog|coverage|read|render)$/;

  /**
   * The status a Lore tool sets, when its result does not say.
   */
  public static readonly LORE_STATUS_OF: Record<string, string> = {
    quest_accept: "in_progress",
    quest_complete: "completed",
    quest_hold: "on_hold",
    quest_unhold: "in_progress",
    quest_ready: "todo",
    quest_shelve: "shelved",
    quest_unshelve: "todo",
    quest_unassign: "todo",
    quest_draft: "draft",
  };

  /**
   * The card of one step, or `undefined` when the tool has none. `name` is
   * the raw tool name (`Edit`, `mcp__lore__quest_complete`), `result` the
   * full tool result when it arrived.
   */
  public static build(options: {
    name: string;
    input?: Record<string, unknown>;
    result?: unknown;
    isError?: boolean;
    /**
     * The harness's working directory (Claude Code's `init` line), the job's
     * checkout: paths under it are stored relative to it.
     */
    cwd?: string;
  }): TraceStepCard | undefined {
    const name = options.name.trim();
    const input = options.input;
    const resultText =
      options.result !== undefined
        ? traceContentText(options.result)
        : undefined;
    if (!input && resultText === undefined) return undefined;
    switch (name) {
      case "Edit":
      case "MultiEdit":
      case "Write":
        return input
          ? TraceStepCards.editCard(name, input, resultText, options.cwd)
          : undefined;
      case "Bash":
        return input
          ? TraceStepCards.bashCard(
              input,
              resultText,
              options.isError === true,
              options.cwd,
            )
          : undefined;
      case "TodoWrite":
      case "TaskCreate":
      case "TaskUpdate":
        return input
          ? TraceStepCards.todoCard(name, input, resultText)
          : undefined;
      default:
        if (name.startsWith("mcp__lore__")) {
          return TraceStepCards.loreCard(
            stripMcpLorePrefix(name),
            input ?? {},
            options.isError === true ? undefined : resultText,
            options.isError === true ? (resultText ?? "") : undefined,
          );
        }
        return undefined;
    }
  }

  // --- edit -------------------------------------------------------------

  public static editCard(
    name: string,
    input: Record<string, unknown>,
    resultText: string | undefined,
    cwd?: string,
    // The whole edit read back for its card's "show the full diff" (#Q5878).
    maxBytes: number = TraceStepCards.EDIT_TEXT_MAX,
  ): TraceEditCard | undefined {
    const rawPath =
      TraceStepCards.str(input.file_path) ?? TraceStepCards.str(input.path);
    if (!rawPath) return undefined;
    // Relative to the job's checkout, so the Diff card links it (#Q5766).
    const path = TraceStepCards.repoPath(rawPath, cwd) ?? rawPath;
    const hunks: TraceCardHunk[] = [];
    if (name === "Write") {
      hunks.push({ old: "", new: TraceStepCards.rawStr(input.content) ?? "" });
    } else if (name === "MultiEdit") {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      for (const edit of edits) {
        if (!edit || typeof edit !== "object") continue;
        const rec = edit as Record<string, unknown>;
        hunks.push({
          old: TraceStepCards.rawStr(rec.old_string) ?? "",
          new: TraceStepCards.rawStr(rec.new_string) ?? "",
        });
      }
    } else {
      hunks.push({
        old: TraceStepCards.rawStr(input.old_string) ?? "",
        new: TraceStepCards.rawStr(input.new_string) ?? "",
      });
    }
    let added = 0;
    let removed = 0;
    for (const hunk of hunks) {
      const counts = TraceStepCards.lineCounts(hunk.old, hunk.new);
      added += counts.added;
      removed += counts.removed;
    }
    const created =
      name === "Write" && resultText !== undefined
        ? /\bcreated successfully\b/i.test(resultText)
        : undefined;
    const kept = TraceStepCards.capHunks(hunks, maxBytes);
    return {
      type: "edit",
      path: path.slice(0, 1000),
      ...(created === true ? { created: true } : {}),
      ...(created === false ? { rewritten: true } : {}),
      hunks: kept.hunks,
      added,
      removed,
      edits: hunks.length,
      ...(kept.truncated ? { truncated: true } : {}),
    };
  }

  /**
   * Lines added and removed by replacing `before` with `after`, once the
   * lines both share at their start and end are set aside.
   */
  public static lineCounts(
    before: string,
    after: string,
  ): { added: number; removed: number } {
    const a = before ? before.replace(/\n$/, "").split("\n") : [];
    const b = after ? after.replace(/\n$/, "").split("\n") : [];
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
      start += 1;
    }
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA -= 1;
      endB -= 1;
    }
    return { added: endB - start, removed: endA - start };
  }

  /**
   * Keeps hunks while their text fits `maxBytes`, cutting the first that
   * does not at a line boundary.
   */
  public static capHunks(
    hunks: TraceCardHunk[],
    maxBytes: number,
  ): { hunks: TraceCardHunk[]; truncated: boolean } {
    const kept: TraceCardHunk[] = [];
    let left = maxBytes;
    for (const hunk of hunks) {
      const size =
        TraceStepCards.bytes(hunk.old) + TraceStepCards.bytes(hunk.new);
      if (size <= left) {
        kept.push(hunk);
        left -= size;
        continue;
      }
      const half = Math.floor(left / 2);
      const oldBudget = hunk.old ? (hunk.new ? half : left) : 0;
      const newBudget =
        left - Math.min(oldBudget, TraceStepCards.bytes(hunk.old));
      const cut = {
        old: TraceStepCards.cutLines(hunk.old, oldBudget),
        new: TraceStepCards.cutLines(hunk.new, newBudget),
      };
      if (cut.old || cut.new) kept.push(cut);
      return { hunks: kept, truncated: true };
    }
    return { hunks: kept, truncated: false };
  }

  /**
   * The head of `text` that fits `maxBytes`, ending on a whole line when
   * one fits.
   */
  public static cutLines(text: string, maxBytes: number): string {
    if (TraceStepCards.bytes(text) <= maxBytes) return text;
    let head = text.slice(0, Math.max(0, maxBytes));
    while (head && TraceStepCards.bytes(head) > maxBytes) {
      head = head.slice(0, -1);
    }
    const nl = head.lastIndexOf("\n");
    return nl > 0 ? head.slice(0, nl + 1) : head;
  }

  // --- bash -------------------------------------------------------------

  public static bashCard(
    input: Record<string, unknown>,
    resultText: string | undefined,
    isError: boolean,
    cwd?: string,
  ): TraceShellCard | TraceTestsCard | TraceGitCard | undefined {
    const command = TraceStepCards.rawStr(input.command)?.trim();
    if (!command) return undefined;
    const shell = TraceStepCards.shellFields(command, resultText, isError);
    if (resultText !== undefined && TraceStepCards.isTestCommand(command)) {
      const tests = TestOutputParsers.parse(resultText);
      if (tests) {
        const dir = TraceStepCards.commandDir(command);
        return {
          type: "tests",
          ...shell,
          ...tests,
          failures: tests.failures.map((failure) => {
            if (!failure.file || failure.project) return failure;
            const file = TraceStepCards.repoPath(failure.file, cwd, dir);
            return file ? { ...failure, file: file.slice(0, 500) } : failure;
          }),
        };
      }
    }
    const git = TraceStepCards.gitFields(command, resultText, isError);
    if (git) return { type: "git", ...shell, ...git };
    return { type: "shell", ...shell };
  }

  public static shellFields(
    command: string,
    resultText: string | undefined,
    isError: boolean,
  ): TraceShellFields {
    const cappedCommand =
      command.length > TraceStepCards.COMMAND_MAX
        ? command.slice(0, TraceStepCards.COMMAND_MAX)
        : command;
    if (resultText === undefined) {
      return { command: cappedCommand, outputTail: [], outputLines: 0 };
    }
    let output = resultText;
    let exitCode: number | undefined = isError ? undefined : 0;
    if (isError) {
      const match = /^Exit code (-?\d+)\s*(?:\n|$)/.exec(output);
      if (match) {
        exitCode = Number(match[1]);
        output = output.slice(match[0].length);
      }
    }
    const lines = output.replace(/\s+$/, "").split(/\r?\n/);
    const all = lines.length === 1 && lines[0] === "" ? [] : lines;
    return {
      command: cappedCommand,
      ...(exitCode !== undefined ? { exitCode } : {}),
      outputTail: all
        .slice(-TraceStepCards.TAIL_LINES)
        .map((line) => line.slice(0, TraceStepCards.LINE_MAX)),
      outputLines: all.length,
    };
  }

  /**
   * A command whose first words, in any of its `&&` / `;` / `|` parts, run
   * a test runner: `bun test`, `vitest`, `yarn test`, `yarn vitest`,
   * `npx vitest`, `yarn v`, or `yarn w <workspace> test|vitest` (#Q5768).
   */
  public static isTestCommand(command: string): boolean {
    return TraceStepCards.programs(command).some((part) =>
      /^(?:bun\s+test|vitest|npx\s+vitest|yarn\s+(?:test|vitest|v)|yarn\s+(?:w|workspace)\s+\S+\s+(?:test|vitest))(?:\s|$)/.test(
        part,
      ),
    );
  }

  /**
   * A command that runs a project's whole check: `alepha verify`, or a
   * `verify` or `v` script (#Q6540).
   */
  public static isVerifyCommand(command: string): boolean {
    return TraceStepCards.programs(command).some((part) =>
      /^(?:(?:npx|yarn|bunx|pnpm)\s+)?(?:alepha\s+verify|(?:yarn|(?:npm|pnpm|bun)\s+run)\s+(?:(?:w|workspace)\s+\S+\s+)?(?:v|verify))(?:\s|$)/.test(
        part,
      ),
    );
  }

  /**
   * What each `&&`, `;`, `|` or line of a command runs, without the
   * variables, `env` and `timeout` it is started with.
   */
  public static programs(command: string): string[] {
    return command
      .split(/&&|\|\||;|\||\n/)
      .map((raw) => {
        let part = raw.trim().replace(/^\(+\s*/, "");
        for (;;) {
          const next = part
            .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "")
            .replace(/^env\s+(?:-u\s+\S+\s+)*/, "")
            .replace(/^timeout\s+\S+\s+/, "");
          if (next === part) return part;
          part = next;
        }
      })
      .filter(Boolean);
  }

  /**
   * The folder a command's leading `cd <dir> &&` moves to, if any.
   */
  public static commandDir(command: string): string | undefined {
    const match = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)\s*(?:&&|;)/.exec(
      command,
    );
    return match ? match[1].replace(/^["']|["']$/g, "") : undefined;
  }

  /**
   * A path relative to the job's checkout (`cwd`): an absolute path under
   * it loses the prefix, a relative one is read from `dir` (the command's
   * `cd`) when given. `undefined` when it lies outside the checkout.
   */
  public static repoPath(
    path: string,
    cwd: string | undefined,
    dir?: string,
  ): string | undefined {
    const root = cwd?.replace(/\/+$/, "");
    const join = (base: string, rest: string): string => {
      const parts: string[] = [];
      for (const segment of `${base}/${rest}`.split("/")) {
        if (!segment || segment === ".") continue;
        if (segment === "..") parts.pop();
        else parts.push(segment);
      }
      return parts.join("/");
    };
    if (path.startsWith("/")) {
      if (!root || !path.startsWith(`${root}/`)) return undefined;
      return path.slice(root.length + 1);
    }
    if (!dir) return path;
    if (dir.startsWith("/")) {
      if (!root || !(dir === root || dir.startsWith(`${root}/`))) {
        return undefined;
      }
      return join(dir.slice(root.length), path);
    }
    return join(dir, path);
  }

  /**
   * What a `git commit` / `git push` printed: commits from `[branch sha]
   * message` lines (or the `-m` message of a quiet commit), the pushed ref
   * from `old..new  src -> dst` lines (or the command's own arguments).
   */
  public static gitFields(
    command: string,
    resultText: string | undefined,
    isError: boolean,
  ): Omit<TraceGitCard, keyof TraceShellFields | "type"> | undefined {
    const commits = /\bgit\s+(?:-[Cc]\s+\S+\s+)*commit\b/.test(command);
    const pushes = /\bgit\s+(?:-[Cc]\s+\S+\s+)*push\b/.test(command);
    if (!commits && !pushes) return undefined;
    const output = resultText ?? "";
    const found: TraceGitCommit[] = [];
    let branch: string | undefined;
    for (const match of output.matchAll(
      /^\[([^\s\]]+)(?: \([^)]*\))? ([0-9a-f]{7,40})\] (.+)$/gm,
    )) {
      branch ??= match[1];
      found.push({ sha: match[2], message: match[3].slice(0, 500) });
    }
    if (commits && found.length === 0 && resultText !== undefined && !isError) {
      const message = TraceStepCards.commitMessageOf(command);
      if (message) found.push({ message: message.slice(0, 500) });
    }
    let remote: string | undefined;
    let remoteRef: string | undefined;
    if (pushes) {
      remote = /^To (\S+)/m.exec(output)?.[1];
      const ref =
        /^\s*[+*!= -]?\s*(?:[0-9a-f]{7,40}\.{2,3}[0-9a-f]{7,40}|\[new branch\])\s+(\S+)\s+->\s+(\S+)/m.exec(
          output,
        );
      if (ref) {
        remoteRef = ref[2];
        branch = ref[2].replace(/^refs\/heads\//, "");
      } else {
        const fromArgs = TraceStepCards.pushBranchOf(command);
        if (fromArgs) {
          remoteRef = fromArgs;
          branch = fromArgs;
        }
      }
    }
    return {
      commits: found.slice(0, TraceStepCards.MAX_COMMITS),
      ...(branch ? { branch: branch.slice(0, 200) } : {}),
      ...(remote ? { remote: remote.slice(0, 500) } : {}),
      ...(remoteRef ? { remoteRef: remoteRef.slice(0, 200) } : {}),
      pushed: pushes && resultText !== undefined && !isError,
    };
  }

  /**
   * The first `-m` message of a `git commit` command, quotes removed.
   */
  public static commitMessageOf(command: string): string | undefined {
    const match =
      /\bcommit\b[^\n]*?\s-[a-zA-Z]*m\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/.exec(
        command,
      );
    if (!match) return undefined;
    const text = match[1] ?? match[2] ?? match[3] ?? "";
    return (
      text
        .replace(/\\(["\\$`])/g, "$1")
        .split("\n")[0]
        ?.trim() || undefined
    );
  }

  /**
   * The branch a `git push` command names (`git push -u origin e/245`,
   * `HEAD:refs/heads/q/6`), when it names one.
   */
  public static pushBranchOf(command: string): string | undefined {
    const match = /\bgit\s+(?:-[Cc]\s+\S+\s+)*push\b([^\n;&|]*)/.exec(command);
    if (!match) return undefined;
    const args = match[1]
      .trim()
      .split(/\s+/)
      .filter((arg) => arg && !arg.startsWith("-") && !/^\d?>/.test(arg));
    if (args.length < 2) return undefined;
    const refspec = args[1].replace(/^\+/, "");
    const dst = refspec.includes(":") ? refspec.split(":")[1] : refspec;
    if (!dst || dst === "HEAD") return undefined;
    return dst.replace(/^refs\/heads\//, "");
  }

  // --- todo -------------------------------------------------------------

  public static todoCard(
    name: string,
    input: Record<string, unknown>,
    resultText: string | undefined,
  ): TraceTodoCard | undefined {
    if (name === "TodoWrite") {
      const todos = Array.isArray(input.todos) ? input.todos : undefined;
      if (!todos) return undefined;
      const items: TraceTodoItem[] = [];
      for (const todo of todos.slice(0, TraceStepCards.MAX_TODOS)) {
        if (!todo || typeof todo !== "object") continue;
        const rec = todo as Record<string, unknown>;
        const content = TraceStepCards.str(rec.content);
        if (!content) continue;
        const activeForm = TraceStepCards.str(rec.activeForm);
        items.push({
          content: content.slice(0, 500),
          status: (TraceStepCards.str(rec.status) ?? "pending").slice(0, 20),
          ...(activeForm ? { activeForm: activeForm.slice(0, 500) } : {}),
        });
      }
      return { type: "todo", todos: items };
    }
    const id =
      TraceStepCards.str(input.taskId) ??
      TraceStepCards.str(input.id) ??
      (typeof input.taskId === "number" ? String(input.taskId) : undefined) ??
      (resultText ? /#(\d+)/.exec(resultText)?.[1] : undefined);
    const content =
      TraceStepCards.str(input.subject) ?? TraceStepCards.str(input.content);
    const activeForm = TraceStepCards.str(input.activeForm);
    const status =
      TraceStepCards.str(input.status) ??
      (name === "TaskCreate" ? "pending" : undefined);
    return {
      type: "todo",
      task: {
        ...(id ? { id: id.slice(0, 64) } : {}),
        ...(content ? { content: content.slice(0, 500) } : {}),
        ...(activeForm ? { activeForm: activeForm.slice(0, 500) } : {}),
        ...(status ? { status: status.slice(0, 20) } : {}),
      },
    };
  }

  // --- lore -------------------------------------------------------------

  public static loreCard(
    tool: string,
    input: Record<string, unknown>,
    resultText: string | undefined,
    /**
     * What a refused call answered.
     */
    refused?: string,
  ): TraceLoreCard | undefined {
    const entity = tool.startsWith("quest_")
      ? "quest"
      : tool.startsWith("folio_")
        ? "folio"
        : tool.startsWith("epic_")
          ? "epic"
          : undefined;
    if (!entity || TraceStepCards.LORE_READ_SUFFIX.test(tool)) {
      return undefined;
    }
    const result = TraceStepCards.record(resultText);
    const number =
      TraceStepCards.int(result.shortId) ??
      TraceStepCards.int(result.number) ??
      TraceStepCards.int(input.shortId) ??
      TraceStepCards.int(input.number);
    const title =
      TraceStepCards.str(result.title) ?? TraceStepCards.str(input.title);
    const status =
      TraceStepCards.str(result.status) ??
      // `quest_complete` on a quest whose branch Lore still has to land
      // answers `landing: true` and no status (#Q5769).
      (result.landing === true ? "landing" : undefined) ??
      (resultText !== undefined
        ? TraceStepCards.LORE_STATUS_OF[tool]
        : undefined) ??
      (tool === "quest_create" && resultText !== undefined
        ? input.draft === true
          ? "draft"
          : "todo"
        : undefined);
    const tags = Array.isArray(input.tags)
      ? input.tags
          .filter((tag): tag is string => typeof tag === "string")
          .map((tag) => tag.trim().toLowerCase().slice(0, 60))
          .filter(Boolean)
          .slice(0, 20)
      : undefined;
    const objectives = TraceStepCards.records(result.objectives);
    let objective: TraceLoreCard["objective"];
    if (tool === "quest_objective_set") {
      const id = TraceStepCards.int(input.objectiveId);
      if (id !== undefined) {
        const found = objectives?.find((it) => it.id === id);
        const objectiveTitle = TraceStepCards.str(found?.title);
        objective = {
          id,
          ...(objectiveTitle ? { title: objectiveTitle.slice(0, 500) } : {}),
          completed: input.completed === true,
        };
      }
    }
    const created = tool.endsWith("_create");
    const project = TraceStepCards.int(input.project);
    const area = TraceStepCards.str(input.area);
    const priority = TraceStepCards.str(input.priority);
    const size = TraceStepCards.int(input.size);
    const excerpt = TraceStepCards.excerptOf(TraceStepCards.textOf(input));
    const titles = TraceStepCards.objectiveTitles(input.objectives);
    const changes =
      tool.endsWith("_update") && refused === undefined
        ? (TraceStepCards.changesOf(result.changes) ??
          TraceStepCards.changesIn(input))
        : undefined;
    const error = refused?.trim().slice(0, TraceStepCards.CHANGE_MAX * 2);
    return {
      type: "lore",
      tool: tool.slice(0, 100),
      entity,
      ...(project !== undefined ? { project } : {}),
      ...(number !== undefined ? { number } : {}),
      ...(title ? { title: title.slice(0, 500) } : {}),
      ...(status ? { status: status.slice(0, 40) } : {}),
      ...(tags?.length ? { tags } : {}),
      ...(objective ? { objective } : {}),
      ...(objectives
        ? {
            objectivesDone: objectives.filter((it) => it.completed === true)
              .length,
            objectivesTotal: objectives.length,
          }
        : {}),
      ...(created ? { created: true } : {}),
      ...(area ? { area: area.slice(0, 100) } : {}),
      ...(priority ? { priority: priority.slice(0, 20) } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(excerpt ? { excerpt } : {}),
      // An update sends the whole list again, and `changes` says what moved.
      ...(created && titles.length ? { objectives: titles } : {}),
      ...(changes?.length ? { changes } : {}),
      ...(error ? { error } : {}),
    };
  }

  /**
   * The card of a call the agent is still writing (#Q6590), from the start
   * of its input. `mask` hides the credentials of a text cut before its end.
   */
  public static writingCard(
    name: string,
    json: string,
    mask: (text: string) => string = (text) => text,
  ): TraceLoreCard | undefined {
    const read = LiveJson.read(json);
    const input = TraceStepCards.masked(read.value, mask);
    const card = TraceStepCards.loreCard(
      stripMcpLorePrefix(name),
      input,
      undefined,
    );
    if (!card) return undefined;
    // The column trims what it stores: the length is the stored text's.
    const text = TraceStepCards.textOf(input)?.trim();
    const titles = TraceStepCards.objectiveTitles(input.objectives);
    const { excerpt: _excerpt, ...rest } = card;
    return {
      ...rest,
      ...(titles.length ? { objectives: titles } : {}),
      writing: {
        at:
          read.key === "title"
            ? "title"
            : read.key === "description" || read.key === "content"
              ? "text"
              : read.key === "objectives"
                ? "objectives"
                : "fields",
        ...(text
          ? {
              tail: text
                .slice(-TraceStepCards.WRITING_TAIL)
                .replace(/^[\uDC00-\uDFFF]/, ""),
              length: text.length,
            }
          : {}),
      },
    };
  }

  protected static masked<T>(value: T, mask: (text: string) => string): T {
    if (typeof value === "string") return mask(value) as T;
    if (Array.isArray(value)) {
      return value.map((it) => TraceStepCards.masked(it, mask)) as T;
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, it]) => [
          key,
          TraceStepCards.masked(it, mask),
        ]),
      ) as T;
    }
    return value;
  }

  protected static textOf(input: Record<string, unknown>): string | undefined {
    return (
      TraceStepCards.rawStr(input.description) ??
      TraceStepCards.rawStr(input.content) ??
      TraceStepCards.rawStr(input.comment) ??
      TraceStepCards.rawStr(input.body)
    );
  }

  protected static objectiveTitles(value: unknown): string[] {
    return (TraceStepCards.records(value) ?? [])
      .map((it) => TraceStepCards.str(it.title))
      .filter((it): it is string => it !== undefined)
      .slice(0, TraceStepCards.MAX_OBJECTIVES)
      .map((it) => it.slice(0, TraceStepCards.OBJECTIVE_MAX));
  }

  /**
   * The first words of a Markdown text, its marks taken off: no heading, no
   * code block, a link by its text.
   */
  protected static excerptOf(markdown: string | undefined): string | undefined {
    if (!markdown) return undefined;
    const plain = markdown
      .slice(0, TraceStepCards.EXCERPT_MAX * 10)
      .replace(/```[\s\S]*?(?:```|$)/g, " ")
      .replace(/^\s{0,3}#{1,6}\s.*$/gm, " ")
      .replace(/^\s*\|.*$/gm, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(?:>|[-*+]|\d+[.)])\s+/gm, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (plain.length <= TraceStepCards.EXCERPT_MAX) return plain || undefined;
    return `${plain.slice(0, TraceStepCards.EXCERPT_MAX).replace(/\s+\S*$/, "")}...`;
  }

  /**
   * What an update says it changed.
   */
  protected static changesOf(value: unknown): TraceLoreChange[] | undefined {
    const changes = TraceStepCards.records(value);
    if (!changes) return undefined;
    const out: TraceLoreChange[] = [];
    for (const it of changes) {
      const field = TraceStepCards.str(it.field);
      if (!field) continue;
      const from = TraceStepCards.str(it.from);
      const to = TraceStepCards.str(it.to);
      const added = TraceStepCards.int(it.added);
      const removed = TraceStepCards.int(it.removed);
      out.push({
        field: field.slice(0, 40),
        ...(from ? { from: from.slice(0, TraceStepCards.CHANGE_MAX) } : {}),
        ...(to ? { to: to.slice(0, TraceStepCards.CHANGE_MAX) } : {}),
        ...(added ? { added } : {}),
        ...(removed ? { removed } : {}),
      });
    }
    return out.slice(0, TraceStepCards.MAX_CHANGES);
  }

  /**
   * The fields an update's own input names, with the values short enough to
   * read, for a call that has not answered or whose answer does not say.
   */
  protected static changesIn(
    input: Record<string, unknown>,
  ): TraceLoreChange[] {
    const changes: TraceLoreChange[] = [];
    for (const [key, value] of Object.entries(input)) {
      const field = TraceStepCards.LORE_FIELDS[key];
      if (!field) continue;
      const to =
        field === "epic"
          ? TraceStepCards.int(value)
            ? `#E${String(value)}`
            : undefined
          : field === "tags"
            ? Array.isArray(value)
              ? value.map(String).join(", ")
              : undefined
            : typeof value === "number"
              ? String(value)
              : TraceStepCards.LORE_LONG.has(field)
                ? undefined
                : TraceStepCards.str(value);
      changes.push({
        field,
        ...(to ? { to: to.slice(0, TraceStepCards.CHANGE_MAX) } : {}),
      });
    }
    return changes.slice(0, TraceStepCards.MAX_CHANGES);
  }

  // --- budget -----------------------------------------------------------

  /**
   * Keeps a message's cards under `budgetBytes` of JSON (#Q5774), apart
   * from the preview budget. First go the TodoWrite lists a later one
   * replaced (the Plan card reads the last), then edit hunks, largest first
   * (the card keeps its path and counts, `truncated`), then the lines the
   * steps of a check that is over printed; past that, the step that would
   * overflow and every later one lose their `card`, and keep their `kind`
   * and `target` for the trace line. A command's live progress (#Q6543)
   * keeps its card before any other, the newest first: it is what the
   * reader looks at, and always near the end.
   */
  public static applyBudget<T extends { card?: unknown }>(
    steps: T[],
    budgetBytes: number = TraceStepCards.MESSAGE_BUDGET,
  ): T[] {
    const sizes = steps.map((step) =>
      step.card === undefined
        ? 0
        : TraceStepCards.bytes(JSON.stringify(step.card)),
    );
    let total = sizes.reduce((sum, size) => sum + size, 0);
    if (total <= budgetBytes) return steps;
    const out = steps.slice();
    const lastList = out.findLastIndex((step) => {
      const card = step.card as TraceStepCard | undefined;
      return card?.type === "todo" && card.todos !== undefined;
    });
    for (let index = 0; index < lastList && total > budgetBytes; index += 1) {
      const card = out[index]!.card as TraceStepCard | undefined;
      if (card?.type !== "todo" || card.todos === undefined) continue;
      const { card: _card, ...rest } = out[index]!;
      out[index] = rest as T;
      total -= sizes[index]!;
      sizes[index] = 0;
    }
    const edits = out
      .map((step, index) => ({ step, index }))
      .filter(
        (it) =>
          (it.step.card as TraceStepCard | undefined)?.type === "edit" &&
          ((it.step.card as TraceEditCard).hunks?.length ?? 0) > 0,
      )
      .sort((a, b) => sizes[b.index] - sizes[a.index]);
    for (const it of edits) {
      if (total <= budgetBytes) break;
      const card = it.step.card as TraceEditCard;
      const cut: TraceEditCard = { ...card, hunks: [], truncated: true };
      const size = TraceStepCards.bytes(JSON.stringify(cut));
      total -= sizes[it.index] - size;
      sizes[it.index] = size;
      out[it.index] = { ...it.step, card: cut };
    }
    if (total <= budgetBytes) return out;
    const runs = out
      .map((step, index) => ({
        index,
        card: step.card as TraceShellCard | undefined,
      }))
      .filter((it) => it.card?.run)
      .toReversed();
    for (const it of runs) {
      const run = it.card!.run!;
      if (TraceRuns.live(run)) continue;
      const card = { ...it.card!, run: TraceRuns.withoutOutput(run) };
      const size = TraceStepCards.bytes(JSON.stringify(card));
      total -= sizes[it.index] - size;
      sizes[it.index] = size;
      out[it.index] = { ...out[it.index], card };
    }
    if (total <= budgetBytes) return out;
    const kept = new Set<number>();
    let used = 0;
    for (const it of runs) {
      if (used + sizes[it.index] > budgetBytes / 2) break;
      used += sizes[it.index];
      kept.add(it.index);
    }
    let exceeded = false;
    return out.map((step, index) => {
      if (step.card === undefined || kept.has(index)) return step;
      if (!exceeded && used + sizes[index] <= budgetBytes) {
        used += sizes[index];
        return step;
      }
      exceeded = true;
      const { card: _card, ...rest } = step;
      return rest as T;
    });
  }

  // --- helpers ----------------------------------------------------------

  protected static readonly encoder = new TextEncoder();

  public static bytes(text: string): number {
    return TraceStepCards.encoder.encode(text).length;
  }

  protected static str(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  protected static rawStr(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
  }

  protected static records(
    value: unknown,
  ): Record<string, unknown>[] | undefined {
    return Array.isArray(value)
      ? value.filter(
          (it): it is Record<string, unknown> =>
            Boolean(it) && typeof it === "object",
        )
      : undefined;
  }

  /**
   * A result's JSON object. One that is not JSON names nothing a card reads.
   */
  protected static record(text: string | undefined): Record<string, unknown> {
    if (!text) return {};
    try {
      const parsed = JSON.parse(text) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  protected static int(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isInteger(value)) return value;
    if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
    return undefined;
  }
}
