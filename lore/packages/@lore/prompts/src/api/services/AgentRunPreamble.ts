import { AgentJobs } from "@lore/core/api";
import {
  type CodeProvider,
  type HostJobSource,
  isBatchBranch,
  isScratchBranch,
  projects,
} from "@lore/core/schemas";
import { $repository } from "alepha/orm";

/**
 * The preamble Lore renders above every agent job's prompt (#Q4224), on a
 * light Agent host: the run is an agent CLI in a workspace directory kept
 * between runs of the same work, with the host's own tools and Lore's MCP
 * server, and no sandbox. It says where things are:
 *
 * - the code, as the job's source prepared it before the agent started
 *   (#E173): a read-only checkout at `./src`, a worktree on the job's branch,
 *   or nothing. The agent never clones, fetches or resets;
 * - Lore, reached through its MCP tools, already configured for the run;
 *   the `lore` CLI is not signed in for the job (its key reaches the MCP
 *   only, and a CLI signed in on the host would reach past the job's pins);
 * - nobody reads the run's chat: what the agent did is what it wrote to
 *   Lore.
 *
 * A prompt marks where the preamble goes with {@link MARKER}: the job's
 * source is settled when the job is started (`AgentJobService`), after the
 * caller built its prompt, so the preamble is rendered there.
 */
export class AgentRunPreamble {
  /**
   * Where a prompt wants the preamble. Replaced by `AgentJobService.start`
   * once the job's source is known; a prompt without it gets the preamble
   * above it.
   */
  public static readonly MARKER = AgentJobs.PREAMBLE_MARKER;

  /**
   * The browser every job may use (#Q4429), whatever its prompt, a
   * project's own included: `playwright-cli` is an optional tool of the
   * host, so the line says when it is worth opening and what to say without
   * it. Building and running the app is allowed in a read job too: it
   * delivers nothing.
   */
  public static readonly BROWSER =
    "- **A browser**, when `playwright-cli` is on this host (`command -v playwright-cli`): use it whenever seeing the app tells you more than reading its code, to reproduce a report, to check a change a person sees, to play a scenario. Build and start the app as the repository's agent instructions say, on a port of its own that no other run uses, and stop it when you are done: running it delivers nothing, so a read-only run may too. The browser runs as this job's user, with no sandbox: open only the app you started, or the copy your instructions name. Without `playwright-cli`, or when the app cannot be started here, say that no browser check was made rather than pretend.";

  /**
   * Where a job's temp files go (#Q6209): Bay gives it a folder of its own on
   * disk and removes it. Where it runs as a user it cannot put that folder
   * over the job's `/tmp`, so the line names the folder to use.
   */
  public static readonly TEMP =
    "- **Temporary files go in `$TMPDIR`**, when it is set, never in a literal `/tmp/...` path: it is this job's own folder on disk, removed when the job ends. `/tmp` may be the host's memory, shared with every other job.";

  /**
   * The autonomous one-shot rule (#Q4689, updated in #E236/#Q5598): members
   * may send live steering messages or attachments mid-run or reply afterward
   * to resume, but a run must never stall waiting for a person to answer.
   * Open decisions still go on their quest with `needs-answer`, follow-ups are
   * filed as loose quests, and the run ends cleanly.
   */
  public static readonly ONE_SHOT =
    "- **Treat this run as autonomous (never stall waiting for a reply).** A member may send live steering messages or files mid-run, or reply afterward to resume this Job session, and you should incorporate any message that arrives — but never pause or wait for a person to answer. What you did is what you wrote to Lore; your final message is a short summary. Never end on a question or wait on a person to act: an open decision goes on the quest it belongs to (a comment, and the tag `needs-answer`), a follow-up you will not take is filed as a loose quest to do (`quest_create` without `draft`, tagged `needs-answer` or `needs-human` when it waits on a person), and a pushed branch is left for Lore's landing run: never push directly to the base branch, never open a pull request. Your reply may name what is left open, where your instructions ask it to, only after it is written in Lore.";

  /**
   * The rule for a write job working a quest or an epic (#E245, #Q5764):
   * the one-shot rule, except that a decision only a member can take may be
   * asked through Lore's `ask` tool, after which the run ends and the answer
   * resumes it. Review, landing and triage runs keep `ONE_SHOT`
   * (`AgentAskPolicy`).
   */
  public static readonly ONE_SHOT_ASK =
    "- **Treat this run as autonomous, with one way to ask.** A member may send live steering messages or files mid-run, or reply afterward to resume this Job session, and you should incorporate any message that arrives. When a decision is the owner's and you cannot go on without it, ask it with Lore's `ask` tool (1 to 4 questions, each with 2 to 4 options, the one you recommend named), then end your turn at once: the run ends waiting, and the member's answer arrives as your next message, resuming this session. Ask only what blocks you; decide everything else yourself. If nobody answers, the quest keeps the tag `needs-answer`, as when you leave the question in a comment. Otherwise never pause or wait for a person: what you did is what you wrote to Lore, your final message is a short summary, a follow-up you will not take is filed as a loose quest to do (`quest_create` without `draft`, tagged `needs-answer` or `needs-human` when it waits on a person), and a pushed branch is left for Lore's landing run: never push directly to the base branch, never open a pull request.";

  /**
   * How a write job's branch lands in Quest Flow: no job pushes directly to
   * the base branch or opens a pull request. Lore's landing run stacks ready
   * `landing` branches (`q/<id>`, `e/<n>`) onto `lore/land`,
   * verifies the batch once, and fast-forwards the base branch.
   */
  public static landing(verifyCommand?: string): string[] {
    const verify = verifyCommand
      ? `\`${verifyCommand}\` (the project's \`verify\` command, the one Lore's own Verify check runs)`
      : "`alepha verify` (when available, or the project's equivalent checks)";
    return [
      `- **Quest Flow (no pull requests)**: verify locally with ${verify}, push your branch, and leave merging to Lore's landing run. Never push directly to the base branch, never open a pull request, and never rebase for another quest's branch: Lore stacks all \`landing\` branches onto the latest base and fast-forwards once green.`,
    ];
  }

  protected readonly projects = $repository(projects);

  /**
   * The project's repository URL, or undefined when it names none.
   */
  public async repositoryOf(projectId: number): Promise<string | undefined> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return project?.repositoryUrl || undefined;
  }

  /**
   * What a chat session that writes is told (#Q6491): a write run's code
   * lines, the temp folder and the browser. Never {@link ONE_SHOT}: somebody
   * is there to answer.
   */
  public chatWriteRules(
    source: HostJobSource,
    repository?: string,
    codeProvider?: CodeProvider,
    verifyCommand?: string,
  ): string[] {
    return [
      ...this.writeLines(source, repository, codeProvider, verifyCommand),
      AgentRunPreamble.TEMP,
      AgentRunPreamble.BROWSER,
    ];
  }

  protected loreGitLines(codeProvider?: CodeProvider): string[] {
    return codeProvider === "lore"
      ? [
          "- **Git and CI live in Lore**: use Lore's MCP tools (`code_*`, `ci_*`). Never run `gh`, and never run the `lore` CLI (a job key reaches `/mcp` only).",
        ]
      : [];
  }

  /**
   * Where a write job's code is, its branch and how it lands.
   */
  protected writeLines(
    source: HostJobSource,
    repository?: string,
    codeProvider?: CodeProvider,
    verifyCommand?: string,
  ): string[] {
    const ref = source.ref ? `\`${source.ref}\`` : "its default branch";
    return [
      isScratchBranch(source.branch)
        ? `- **You are already in a git worktree of ${repository}**, on \`${source.branch}\`, a local start branch made from ${ref} that is never pushed. Accept a quest before you push its branch: Lore refuses a push for one that is not in progress. A quest of no epic goes on its own branch \`q/<id>\` (the quest's number), and a quest of an epic on \`e/<n>\` (the epic's number), never on \`q/<id>\`, which Lore refuses. Switch to that branch before the quest's first change (\`git switch -c q/<id> origin/<base>\`, or \`git switch q/<id>\` when the remote already has it), commit there, and push it (\`git push -u origin q/<id>\`). Lore lands \`q/<id>\` and \`e/<n>\` branches only. Do not make another worktree.`
        : isBatchBranch(source.branch)
          ? `- **You are already in a git worktree of ${repository}**, on \`${source.branch}\`, this run's one branch, made from ${ref} or continuing the branch the remote already has. Every quest this run works goes on it: one commit per quest, naming it, pushed after each quest. Lore records the branch on each quest you accept and lands them from there. Do not make another worktree or branch, and do not rename this one.`
          : `- **You are already in a git worktree of ${repository}**, on branch \`${source.branch}\`, made from ${ref} or continuing the branch the remote already has. Do not make another worktree or branch, and do not rename this one. The repository's procedure may ask for a worktree of your own or a branch cut from the latest main: this run has both already, so skip those steps.`,
      ...(source.resume
        ? [
            "- **This run continues an earlier one that ended unfinished** (a timeout, an error or a cancel): the worktree is as that run left it, uncommitted changes and unpushed commits included. Read `git status`, `git log` and the quest or epic discussion first, and carry on from there rather than starting over.",
          ]
        : []),
      "- **Push before you finish**: unpushed work is kept on the host, not delivered.",
      ...AgentRunPreamble.landing(verifyCommand),
      ...this.loreGitLines(codeProvider),
    ];
  }

  /**
   * The preamble's lines for a job's source. `repository` is the URL the
   * job was prepared from, for `read` and `write`.
   */
  public render(
    source: HostJobSource,
    repository?: string,
    codeProvider?: CodeProvider,
    /**
     * The job may ask a member through `ask` (`AgentAskPolicy`, #Q5764).
     */
    mayAsk = false,
    /**
     * The project's `verify` command (#Q5851, #Q6183).
     */
    verifyCommand?: string,
    /**
     * What the job's bot remembers (`BuiltinBotRegistry.memoryOf`, #Q5993).
     */
    memory?: string,
  ): string {
    const ref = source.ref ? `\`${source.ref}\`` : "its default branch";
    const code =
      source.mode === "read"
        ? [
            `- **The code of ${repository} at ${ref}** is in \`./src\`, checked out before you started (\`git -C src rev-parse HEAD\` gives the commit, \`git -C src log\` its history). It is read-only: this run writes only to Lore. Do not clone, fetch or check out anything.`,
            ...this.loreGitLines(codeProvider),
          ]
        : source.mode === "write"
          ? this.writeLines(source, repository, codeProvider, verifyCommand)
          : [
              "- **This project names no repository** in Lore, so the workspace holds no code. Work from Lore alone, unless the project's procedure below says where its code lives.",
            ];
    return [
      "## Where things are",
      "",
      "- **You are an agent job** on one of the project's Agent hosts, in this run's workspace: a directory kept between runs of the same work, so what a previous run left beside the code is still here.",
      ...code,
      "- **Lore is reached through its MCP tools**, already configured for this run (server `lore`): every Lore read and write goes through them. The `lore` CLI is not signed in for you: do not use it.",
      // #Q4822: a job runs as the member who started it.
      '- **You act as the member who started this job**: `assignee: "me"` on `quest_list` is them. A quest assigned to them, or to nobody, is yours to take; a quest assigned to anybody else is theirs, Lore refuses `quest_accept` on it, and you never `quest_assign` it to yourself to get past that.',
      AgentRunPreamble.TEMP,
      AgentRunPreamble.BROWSER,
      mayAsk ? AgentRunPreamble.ONE_SHOT_ASK : AgentRunPreamble.ONE_SHOT,
      ...(memory ? ["", memory] : []),
    ].join("\n");
  }

  /**
   * A prompt with its preamble in place: at the marker, or above it.
   */
  public place(prompt: string, preamble: string): string {
    return prompt.includes(AgentRunPreamble.MARKER)
      ? prompt.replace(AgentRunPreamble.MARKER, () => preamble)
      : `${preamble}\n\n${prompt}`;
  }
}
