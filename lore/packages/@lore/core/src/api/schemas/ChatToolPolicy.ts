/**
 * Server-side tool policy for machine-backed chat sessions (#Q4895).
 *
 * Moves the chat excluded-tool table out of Alepha AI's `LoreAiToolset` into
 * `@lore/core` so `JobKeyService` enforces it authoritatively on `tools/call`
 * and hides excluded tools in `tools/list`, and `BotService.toolNames()`
 * derives selectable tools directly from the MCP registry minus `EXCLUDED`.
 *
 * Every exclusion states its reason so the policy stays reviewable.
 */
export class ChatToolPolicy {
  public static readonly HOST =
    "Reaches into a machine, a job or a deployed copy's settings, or reads a stack's logs: stays on its page.";
  public static readonly ASK =
    "Pauses an agent job on a member's answer: a chat has its member in the room already, and asks in its reply.";
  public static readonly SECRET =
    "Mints, rotates or deletes a credential, or lists them: never through a chat.";
  public static readonly CROSS =
    "Spans projects, or reads the member's own inbox across them, and a run is pinned to its room's project, its answer read by the room.";
  public static readonly AGENTS =
    "Changes how agents, prompts and notifications run: kept off the agents themselves, on the settings pages.";
  public static readonly ROOM =
    "The agent answers in its room and reads that room already: another room is out of its reach by design.";
  public static readonly FILES =
    "Moves a file: a chat turn has no file to hand a tool, and a file's bytes are no answer for a model.";
  public static readonly REPORTER =
    "Writes to an outside reporter, and its gate checks no project rank: stays on the Feedback page.";
  public static readonly REDEPLOYS =
    "Redeploys every copy of the project's apps that shows its personas, all at once, as a side effect of editing one: stays on the Personas page.";
  public static readonly FORGE =
    "Connects the project to its forge through an install and a sign-in in the browser: stays on the settings page.";
  public static readonly SETTINGS =
    "Turns a project's capabilities on and off, which widens or narrows what every rank may do: stays on Settings > Capabilities (#Q4727).";
  public static readonly MACHINE =
    "Enrols, upgrades, reconfigures, lends or deletes a machine running Bay (#Q4951): a member does it on the Machines page, never a bot.";
  public static readonly MERGE =
    "Merges code or writes commit check statuses (#Q5444): Lore's lander or a member does that, never a bot.";

  /**
   * The project-agent-only memory rewrite tool (#Q4612, #Q4897): never shown
   * outside a project bot's session, and always permitted for a project
   * agent even when `agent.tools` narrows its other tools.
   */
  public static readonly MEMORY_TOOL = "memory_update";

  /**
   * How a bot looks at a file the member attached to the message it
   * answers (#Q5160): always permitted in a chat, even when `agent.tools`
   * narrows the agent's other tools, since the turn names the file and an
   * agent that cannot open it answers blind. It reads only a file of a room
   * the member reads.
   */
  public static readonly ATTACHMENT_TOOL = "chat_attachment_get";

  /**
   * How a bot shows a card under its answer (#E249): always permitted in a
   * chat, even when `agent.tools` narrows the bot's other tools, since it
   * grants no right (a card's button only posts the member's next
   * message); never shown to nor callable by anything but a chat session's
   * key, which is the only caller with an answer to show it under.
   */
  public static readonly CARD_TOOL = "card_show";

  /**
   * The tools a chat holds for the member's confirmation card only while
   * the job they name (`id`) is running (#Q5795): cancelling a running job
   * kills its agent mid-turn and cannot be taken back, while cancelling a
   * queued one only drops a job that never started.
   */
  public static readonly CONFIRM_WHEN_RUNNING: ReadonlySet<string> = new Set([
    "job_cancel",
  ]);

  /**
   * Every MCP tool a chat session is never allowed to call, with its reason.
   * The account tools that carry no secret stay allowed (#Q4650); `epic_list` stays allowed for
   * host chat (Alepha AI's `getEpicRefs` is not an MCP tool). A chat bot
   * cancels and moves a job, lists the Agent hosts and runs free text on one
   * (`job_cancel`, `job_move`, `agent_hosts`, `agent_run`, #Q5795) under its
   * member's rights; the rest of a host's and a job's tools stay on their
   * pages.
   */
  public static readonly EXCLUDED: Record<string, string> = {
    account_default: ChatToolPolicy.SECRET,
    account_delete: ChatToolPolicy.SECRET,
    account_get: ChatToolPolicy.SECRET,
    account_lend: ChatToolPolicy.SECRET,
    account_list: ChatToolPolicy.SECRET,
    account_move: ChatToolPolicy.SECRET,
    account_revoke: ChatToolPolicy.SECRET,
    account_unlend: ChatToolPolicy.SECRET,
    account_update: ChatToolPolicy.SECRET,
    account_verify: ChatToolPolicy.SECRET,
    ask: ChatToolPolicy.ASK,
    app_instance_create: ChatToolPolicy.HOST,
    app_instance_delete: ChatToolPolicy.HOST,
    app_instance_update: ChatToolPolicy.HOST,
    bot_create: ChatToolPolicy.AGENTS,
    bot_delete: ChatToolPolicy.AGENTS,
    bot_reset: ChatToolPolicy.AGENTS,
    bot_update: ChatToolPolicy.AGENTS,
    channel_delete: ChatToolPolicy.AGENTS,
    channel_update: ChatToolPolicy.AGENTS,
    chat_message_list: ChatToolPolicy.ROOM,
    chat_message_send: ChatToolPolicy.ROOM,
    chat_room_list: ChatToolPolicy.ROOM,
    ci_run: ChatToolPolicy.HOST,
    code_status_set: ChatToolPolicy.MERGE,
    feedback_attachment_get: ChatToolPolicy.FILES,
    feedback_comment_add: ChatToolPolicy.REPORTER,
    folio_attachment_add: ChatToolPolicy.FILES,
    github_disconnect: ChatToolPolicy.FORGE,
    host_jobs: ChatToolPolicy.HOST,
    inbox_list: ChatToolPolicy.CROSS,
    inbox_read: ChatToolPolicy.CROSS,
    job_freeze: ChatToolPolicy.AGENTS,
    job_poke: ChatToolPolicy.HOST,
    job_unfreeze: ChatToolPolicy.AGENTS,
    machine_apps_scale: ChatToolPolicy.MACHINE,
    machine_commands: ChatToolPolicy.MACHINE,
    machine_config_set: ChatToolPolicy.MACHINE,
    machine_config_patch: ChatToolPolicy.MACHINE,
    machine_restart: ChatToolPolicy.MACHINE,
    machine_create: ChatToolPolicy.MACHINE,
    machine_default: ChatToolPolicy.MACHINE,
    machine_delete: ChatToolPolicy.MACHINE,
    machine_enrol: ChatToolPolicy.MACHINE,
    machine_get: ChatToolPolicy.MACHINE,
    machine_ingress_get: ChatToolPolicy.MACHINE,
    machine_ingress_set: ChatToolPolicy.MACHINE,
    machine_lend: ChatToolPolicy.MACHINE,
    machine_list: ChatToolPolicy.MACHINE,
    machine_unlend: ChatToolPolicy.MACHINE,
    machine_update: ChatToolPolicy.MACHINE,
    machine_upgrade: ChatToolPolicy.MACHINE,
    machine_upgrade_all: ChatToolPolicy.MACHINE,
    persona_create: ChatToolPolicy.REDEPLOYS,
    persona_delete: ChatToolPolicy.REDEPLOYS,
    persona_signin_url: ChatToolPolicy.SECRET,
    persona_update: ChatToolPolicy.REDEPLOYS,
    project_list: ChatToolPolicy.CROSS,
    project_capability_set: ChatToolPolicy.SETTINGS,
    project_merge: ChatToolPolicy.CROSS,
    prompt_delete: ChatToolPolicy.AGENTS,
    prompt_duplicate: ChatToolPolicy.AGENTS,
    prompt_update: ChatToolPolicy.AGENTS,
    quest_attachment_add: ChatToolPolicy.FILES,
    quest_attachment_get: ChatToolPolicy.FILES,
    sigil_create: ChatToolPolicy.SECRET,
    sigil_delete: ChatToolPolicy.SECRET,
    sigil_list: ChatToolPolicy.SECRET,
    sigil_rotate: ChatToolPolicy.SECRET,
    stack_logs: ChatToolPolicy.HOST,
    subscription_set: ChatToolPolicy.AGENTS,
    threshold_set: ChatToolPolicy.AGENTS,
    usecase_run_attachment_add: ChatToolPolicy.FILES,
  };

  /**
   * Whether a chat job key's call to `name` is held for the member's approval
   * on a confirmation card before it runs (#Q4896): a tool declaring
   * `destructiveHint: true`, a delete nobody can take back, and a tool of
   * {@link CONFIRM_WHEN_RUNNING} whose job is running (`jobStatus`, which the
   * caller reads, #Q5795). Nothing else asks: a bot is trusted, under
   * its member's rank (#Q5093).
   */
  public static needsConfirmation(
    name: string,
    annotations?: { destructiveHint?: boolean },
    jobStatus?: string,
  ): boolean {
    if (annotations?.destructiveHint === true) return true;
    return (
      ChatToolPolicy.CONFIRM_WHEN_RUNNING.has(name) && jobStatus === "running"
    );
  }

  /**
   * Deterministic JSON serialization (sorted object keys, undefined fields
   * omitted) used to hash tool call arguments for one-shot confirmation grants
   * (#Q4896).
   */
  public static canonicalJson(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map((it) => ChatToolPolicy.canonicalJson(it)).join(",")}]`;
    }
    if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      return `{${Object.keys(obj)
        .sort()
        .filter((key) => obj[key] !== undefined)
        .map(
          (key) =>
            `${JSON.stringify(key)}:${ChatToolPolicy.canonicalJson(obj[key])}`,
        )
        .join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
  }

  /**
   * Whether `name` is excluded from all chat sessions.
   */
  public static isExcluded(name: string): boolean {
    return Object.hasOwn(ChatToolPolicy.EXCLUDED, name);
  }

  /**
   * Whether `name` is allowed for a chat session with the given scope.
   */
  public static isAllowed(
    name: string,
    scope?: { allowedTools?: string[] | null; hasAgentMemory?: boolean },
  ): boolean {
    if (ChatToolPolicy.isExcluded(name)) return false;
    if (name === ChatToolPolicy.ATTACHMENT_TOOL) return true;
    if (name === ChatToolPolicy.CARD_TOOL) return true;
    if (name === ChatToolPolicy.MEMORY_TOOL) {
      return scope?.hasAgentMemory === true;
    }
    if (scope?.allowedTools && scope.allowedTools.length > 0) {
      return scope.allowedTools.includes(name);
    }
    return true;
  }
}
