/**
 * Server-side tool policy for machine-backed chat sessions (#Q4895).
 *
 * A chat bot may call every MCP tool (#Q5896): the member's own rank decides
 * each call, the session stays pinned to its room's project, and a bot whose
 * tools were narrowed on its page keeps only those. There is no exclusion
 * list. Every delete is held on the member's confirmation card
 * ({@link ChatToolPolicy.needsConfirmation}). `JobKeyService` enforces it on
 * `tools/call` and filters `tools/list` with it.
 */
export class ChatToolPolicy {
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
   * The tools that remove something for one `verb` only, held for that verb
   * and never for the others (#Q5896).
   */
  public static readonly REMOVING_VERBS: Record<string, string> = {
    subscription_set: "remove",
  };

  /**
   * The deletes that take `confirm` and, without it, delete nothing and
   * answer what would go (#Q6452). That answer reaches the chat at once, so
   * the member reads it before the card of the call that deletes.
   */
  public static readonly PREVIEWS_WITHOUT_CONFIRM: ReadonlySet<string> =
    new Set(["artifact_delete"]);

  /**
   * Whether a chat job key's call to `name` is held for the member's approval
   * on a confirmation card before it runs (#Q4896): a tool declaring
   * `destructiveHint: true`, which every tool that deletes, removes or revokes
   * does (#Q5896, `mcp-destructive-hints.spec.ts`), and a tool of
   * {@link CONFIRM_WHEN_RUNNING} whose job is running (`jobStatus`, which the
   * caller reads, #Q5795), and a call whose `verb` removes
   * ({@link REMOVING_VERBS}), and a prompt run that passes the confirmation
   * its option needs (#Q6102), which is the member's to give. Nothing else asks: a bot is trusted, under
   * its member's rank (#Q5093).
   */
  public static needsConfirmation(
    name: string,
    annotations?: { destructiveHint?: boolean },
    jobStatus?: string,
    args?: Record<string, unknown>,
  ): boolean {
    // ⚠️ Absent or `false`, nothing else: `args` is what the caller sent,
    // before the tool's schema read it.
    if (
      ChatToolPolicy.PREVIEWS_WITHOUT_CONFIRM.has(name) &&
      args !== undefined &&
      (args.confirm === undefined || args.confirm === false)
    ) {
      return false;
    }
    if (annotations?.destructiveHint === true) return true;
    if (name === "prompt_run" && args?.confirm === true) return true;
    const removing = ChatToolPolicy.REMOVING_VERBS[name];
    if (removing !== undefined && args?.verb === removing) return true;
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
   * Whether `name` is allowed for a chat session with the given scope.
   */
  public static isAllowed(
    name: string,
    scope?: { allowedTools?: string[] | null; hasMemory?: boolean },
  ): boolean {
    if (name === ChatToolPolicy.ATTACHMENT_TOOL) return true;
    if (name === ChatToolPolicy.CARD_TOOL) return true;
    if (name === ChatToolPolicy.MEMORY_TOOL) {
      return scope?.hasMemory === true;
    }
    if (scope?.allowedTools && scope.allowedTools.length > 0) {
      return scope.allowedTools.includes(name);
    }
    return true;
  }
}
