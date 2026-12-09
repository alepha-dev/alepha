import { AgentJobs } from "@lore/core/api";
import {
  type HostJobSource,
  type JobMergePolicy,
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
   * The one-shot rule (#Q4689), the last line of every job's preamble, so
   * every built-in prompt opens with it: a job's chat has no reader and
   * nobody answers it, so a run never ends on a question or on something
   * waiting for a person. A decision goes on its quest, a follow-up is a
   * loose quest to do, tagged when it waits on a person (#Q4809). The tag is Plan's `QUEST_NEEDS_ANSWER_TAG`, written out:
   * this package does not depend on Plan.
   */
  public static readonly ONE_SHOT =
    "- **Nobody reads this run's chat, and nobody answers it: the run is one-shot.** What you did is what you wrote to Lore; your final message is a short summary. Never end on a question, or on something waiting for a person to act: an open decision goes on the quest it belongs to (a comment, and the tag `needs-answer`), a follow-up you will not take is filed as a loose quest to do (`quest_create` without `draft`, tagged `needs-answer` or `needs-human` when it waits on a person), and a pull request is landed in the run, as your instructions below say. Your reply may name what is left open, where your instructions ask it to, but only after it is written in Lore: nobody answers the reply.";

  /**
   * The project's merge policy for a write job's pull request (#Q4690),
   * above the prompt's own landing steps, which it overrides: under
   * `github` the job leaves landing to GitHub's auto-merge, under `review`
   * it merges nothing. Under `lore` (absent) it lands its pull request as
   * its prompt says, and Lore lands one it leaves open.
   */
  public static landing(policy?: JobMergePolicy): string[] {
    if (policy === "github") {
      return [
        "- **This project's pull requests land by GitHub's auto-merge**: turn it on (`gh pr merge <number> --auto --rebase`) and leave the pull request ready. If the repository refuses it, never merge it yourself, whatever your instructions below say: the pull request then waits for the owner, who chose this.",
      ];
    }
    if (policy === "review") {
      return [
        "- **This project's pull requests wait for a person's review**: mark yours ready for review and leave it. Never merge it and never turn on auto-merge, whatever your instructions below say.",
      ];
    }
    return [
      "- **Lore lands this project's job pull requests too**: one you leave open is rebase-merged once your run has ended, its checks are green and GitHub reports it mergeable.",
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
   * The preamble's lines for a job's source. `repository` is the URL the
   * job was prepared from, for `read` and `write`.
   */
  public render(
    source: HostJobSource,
    repository?: string,
    mergePolicy?: JobMergePolicy,
  ): string {
    const ref = source.ref ? `\`${source.ref}\`` : "its default branch";
    const code =
      source.mode === "read"
        ? [
            `- **The code of ${repository} at ${ref}** is in \`./src\`, checked out before you started (\`git -C src rev-parse HEAD\` gives the commit, \`git -C src log\` its history). It is read-only: this run writes only to Lore. Do not clone, fetch or check out anything.`,
          ]
        : source.mode === "write"
          ? [
              `- **You are already in a git worktree of ${repository}**, on branch \`${source.branch}\`, made from ${ref} or continuing the branch the remote already has. Do not make another worktree or branch, and do not rename this one. The repository's procedure may ask for a worktree of your own or a branch cut from the latest main: this run has both already, so skip those steps.`,
              ...(source.resume
                ? [
                    "- **This run continues an earlier one that ended unfinished** (a timeout, an error or a cancel): the worktree is as that run left it, uncommitted changes and unpushed commits included. Read `git status`, `git log` and the branch's open pull request first, and carry on from there rather than starting over.",
                  ]
                : []),
              "- **Push before you finish**: unpushed work is kept on the host, not delivered.",
              ...AgentRunPreamble.landing(mergePolicy),
            ]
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
      AgentRunPreamble.BROWSER,
      AgentRunPreamble.ONE_SHOT,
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
