/**
 * Server-side tool policy for host-backed chat sessions (#Q4895).
 *
 * Moves the chat excluded-tool table out of Alepha AI's `LoreAiToolset` into
 * `@lore/core` so `JobKeyService` enforces it authoritatively on `tools/call`
 * and hides excluded tools in `tools/list`, and `ChatAgentService.toolNames()`
 * derives selectable tools directly from the MCP registry minus `EXCLUDED`.
 *
 * Every exclusion states its reason so the policy stays reviewable.
 */
export class ChatToolPolicy {
  public static readonly HOST =
    "Reaches into a host, a job or a deployed copy's settings, or reads a stack's logs: stays on its page.";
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
    "Redeploys every copy of the project's apps that shows its personas: a deploy stays on its page.";
  public static readonly FORGE =
    "Connects the project to its forge through an install and a sign-in in the browser: stays on the settings page.";
  public static readonly SETTINGS =
    "Turns a project's capabilities on and off, which widens or narrows what every rank may do: stays on Settings > Capabilities (#Q4727).";
  public static readonly MACHINE =
    "Enrols, upgrades, reconfigures, lends or deletes a machine running Bay (#Q4951): a member does it on the Machines page, never a chat agent.";
  public static readonly TRUST =
    "Trusts a pull request's text for agents (#Q4233): a member decides it on the page, never a model reading that text.";

  /**
   * The project-agent-only memory rewrite tool (#Q4612, #Q4897): never shown
   * outside a project chat agent's session, and always permitted for a project
   * agent even when `agent.tools` narrows its other tools.
   */
  public static readonly MEMORY_TOOL = "memory_update";

  /**
   * Every MCP tool a chat session is never allowed to call, with its reason.
   * `agent_account_*` stay allowed per #Q4650; `epic_list` stays allowed for
   * host chat (Alepha AI's `getEpicRefs` is not an MCP tool).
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
    agent_hosts: ChatToolPolicy.HOST,
    agent_run: ChatToolPolicy.HOST,
    app_instance_create: ChatToolPolicy.HOST,
    app_instance_delete: ChatToolPolicy.HOST,
    app_instance_update: ChatToolPolicy.HOST,
    channel_delete: ChatToolPolicy.AGENTS,
    channel_update: ChatToolPolicy.AGENTS,
    chat_agent_create: ChatToolPolicy.AGENTS,
    chat_agent_delete: ChatToolPolicy.AGENTS,
    chat_agent_update: ChatToolPolicy.AGENTS,
    chat_message_list: ChatToolPolicy.ROOM,
    chat_message_send: ChatToolPolicy.ROOM,
    chat_room_list: ChatToolPolicy.ROOM,
    feedback_attachment_get: ChatToolPolicy.FILES,
    feedback_comment_add: ChatToolPolicy.REPORTER,
    folio_attachment_add: ChatToolPolicy.FILES,
    github_connect: ChatToolPolicy.FORGE,
    github_disconnect: ChatToolPolicy.FORGE,
    github_install: ChatToolPolicy.FORGE,
    host_default_deploy: ChatToolPolicy.HOST,
    host_jobs: ChatToolPolicy.HOST,
    host_stats: ChatToolPolicy.HOST,
    inbox_list: ChatToolPolicy.CROSS,
    inbox_read: ChatToolPolicy.CROSS,
    job_cancel: ChatToolPolicy.HOST,
    job_freeze: ChatToolPolicy.AGENTS,
    job_poke: ChatToolPolicy.HOST,
    job_unfreeze: ChatToolPolicy.AGENTS,
    machine_commands: ChatToolPolicy.MACHINE,
    machine_config_set: ChatToolPolicy.MACHINE,
    machine_create: ChatToolPolicy.MACHINE,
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
    pull_request_trust: ChatToolPolicy.TRUST,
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
   * Non-destructive MCP tools that still require a member's explicit approval
   * on a confirmation card before a chat session may run them (#Q4631, #Q4896):
   * release publishes, cross-project feedback, prompt runs, deploys, rollbacks,
   * workflow runs, and Land the PR's follow-up job (#Q5087).
   */
  public static readonly CARDED: ReadonlySet<string> = new Set([
    "release_publish",
    "feedback_submit",
    "prompt_create",
    "prompt_run",
    "deploy_start",
    "deploy_rollback",
    "stack_deploy",
    "stack_rollback",
    "workflow_run",
    "workflow_rerun",
    "workflow_cancel",
    "job_pull_request_land",
  ]);

  /**
   * Whether a chat job key's call to `name` must be held for member approval
   * on a confirmation card before executing (#Q4896): every MCP tool declaring
   * `destructiveHint: true` plus {@link CARDED}.
   */
  public static needsConfirmation(
    name: string,
    annotations?: { destructiveHint?: boolean },
  ): boolean {
    return (
      annotations?.destructiveHint === true || ChatToolPolicy.CARDED.has(name)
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
    if (name === ChatToolPolicy.MEMORY_TOOL) {
      return scope?.hasAgentMemory === true;
    }
    if (scope?.allowedTools && scope.allowedTools.length > 0) {
      return scope.allowedTools.includes(name);
    }
    return true;
  }
}
