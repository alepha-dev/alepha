import type { ChatSkillSummary } from "@lore/core/api";

/**
 * What a chat session's preamble says of the project's prompts (#Q4901): the
 * ones the bot follows in the conversation, and the ones it starts as an
 * agent job, in a session of their own (#Q6624).
 *
 * - {@link skillsSection}: the skills, loaded with `prompt_get`.
 * - {@link jobsSection}: the prompts started with `prompt_run`.
 * - {@link epicSection}: an epic the bot filed is reviewed at once, by the
 *   first of those; its work waits for the member's click.
 */
export class ChatJobPrompts {
  public static readonly RUN_TOOL = "prompt_run";
  public static readonly WAKE_TOOL = "session_wake_on";
  protected static readonly REVIEW = "review-epic";
  protected static readonly WORK = "work-epic";

  /**
   * The prompts whose steps the bot follows itself. `prompt_get` answers the
   * words and the rules apart (#Q6676), so the bot is told what to do with
   * the rules.
   */
  public static skillsSection(
    projectId: number,
    skills: ChatSkillSummary[],
  ): string | undefined {
    const own = skills.filter((it) => !it.jobBot);
    if (own.length === 0) return undefined;
    return [
      "## Project skills",
      "",
      `This project defines reusable prompts you can load as skills. When a request matches one of them, call \`prompt_get\` with its \`name\` and \`project: ${projectId}\` and follow its steps. A message starting with \`/<name>\` explicitly invokes that skill: load it with \`prompt_get\` and treat any trailing text as context or arguments. When the answer carries \`rules\`, follow its \`rules.text\` as the project's own rules for that prompt, which win where they differ from its words; with a \`rules.reason\` instead, say it and do not follow the prompt.`,
      "",
      ...own.map((it) => ChatJobPrompts.line(it)),
    ].join("\n");
  }

  /**
   * The prompts a job runs, never the conversation. `writes`: this session
   * has a worktree, so a quest asked of it is its own to work.
   */
  public static jobsSection(
    projectId: number,
    skills: ChatSkillSummary[],
    options: { writes: boolean },
  ): string | undefined {
    const jobs = skills.filter((it) => it.jobBot);
    if (jobs.length === 0) return undefined;
    return [
      "## Prompts that run as sessions of their own",
      "",
      "These prompts run as an agent job, in a session of their own under the bot named, never in this conversation.",
      "",
      `- **Asked for one, start it at once**: by \`/<name>\` or in the member's own words, call \`prompt_run\` with its \`name\`, \`project: ${projectId}\` and its args as \`arg=number\`, for instance \`set: ["epic=12"]\`. Ask only for an arg you cannot tell. Do not load it with \`prompt_get\`, do not follow its steps yourself, and never tell the member to send \`/<name>\`.`,
      '- **Then say it started and link its session**: a `card_show` with a `ref` block, `kind: "job"` and the `jobId` you were answered (or `queuedBehind`, the run it waits for).',
      "- **Refused because a run of it is going**: the refusal names that job. Link it instead of starting another. Refused for anything else (the member's rights, no machine, the item's status): say why, and stop.",
      ...(options.writes
        ? [
            "- **This session writes**: a quest the member asks you for in their own words is yours to work in its worktree. Only `/<name>`, or a request for a job or a session of its own, starts one.",
          ]
        : []),
      "",
      ...jobs.map((it) => ChatJobPrompts.line(it)),
    ].join("\n");
  }

  /**
   * An epic from its filing to its work. `canWait`: this session can be
   * woken when the review's job ends (a personal session, never a room).
   */
  public static epicSection(
    skills: ChatSkillSummary[],
    options: { canWait: boolean },
  ): string | undefined {
    const has = (name: string) =>
      skills.some((it) => it.jobBot && it.name === name);
    const review = has(ChatJobPrompts.REVIEW);
    const work = has(ChatJobPrompts.WORK);
    if (!review && !work) return undefined;
    const lines: string[] = [];
    if (review) {
      lines.push(
        "- **An epic you file is reviewed at once.** Asking you for an epic asks for its review too: once the epic and every one of its quests are filed, start `review-epic` on it, without asking and without a button, unless the member said not to. Once per epic: later edits start no other review.",
        ...(options.canWait
          ? [
              "- **Then wait for it**: call `session_wake_on` with `job` (the review's job id) and a `note` naming the epic and what to do next, say you will come back with its questions, and end your turn. Never poll. This session holds one wake: with several reviews going, wait for one, then for the next. When the answer is `reached`, the review already ended: read it at once.",
              "- **When it ends**: read the job with `job_get` and the epic with `epic_get`. If the job did not succeed, say why and show an `actions` card with one button that starts the review again.",
            ]
          : [
              "- **You cannot wait for it here**: say that its questions will be on the epic's Review tab.",
            ]),
        "- **Questions left open**: ask them here one at a time, blockers first: the context in your answer, then a `choice` card whose options are the item's suggestions, each with its cost as `description`, and whose `recommended` names the one the review recommends, when it recommends one. Record what the member answers with `epic_review_answer`, then ask the next. Never answer one yourself.",
      );
    }
    if (work) {
      lines.push(
        `- **${review ? "Nothing left open" : "Once the epic and every one of its quests are filed"}**: end with a \`card_show\` whose \`title\` asks whether to start the work, holding \`{ "type": "actions", "buttons": [{ "label": "Start work", "posts": "Start work on #E12" }] }\`, with the epic's own number and in the member's language. Never start an epic's work without that click or the member's own request.`,
        "- **The click, or the member asking for the epic's work, is their decision that its plan is ready**: mark a `draft` epic ready with `epic_set_status`, then start `work-epic` on it. If a review blocker is still open and they did not click, name it and ask first.",
      );
    }
    return ["## An epic's review and its work", "", ...lines].join("\n");
  }

  protected static line(skill: ChatSkillSummary): string {
    const args = skill.args.map((it) => `${it.name}:${it.type}`).join(", ");
    const about = [
      ...(skill.jobBot ? [`@${skill.jobBot}`] : []),
      ...(args ? [`args: ${args}`] : []),
    ].join("; ");
    const description = skill.description.trim();
    return `- \`${skill.name}\`${about ? ` (${about})` : ""}${description ? `: ${description}` : ""}`;
  }
}
