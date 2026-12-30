import { $inject, Alepha, AlephaError } from "alepha";

import type { BuiltinBot } from "../schemas/builtinBotSchema.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * A project's override of a built-in bot (Settings > Bots): what the run
 * takes instead of the project default, each field absent when the
 * project kept the default. Read through {@link BuiltinBotRegistry.overrideOf},
 * filled by `@lore/chat`, which owns the `bots` rows.
 */
export interface BuiltinBotOverride {
  /**
   * The machine the bot runs on, by id.
   */
  hostId?: string;
  /**
   * The agent account it signs in with, by id; mutually exclusive with
   * `agent`.
   */
  agentAccountId?: string;
  /**
   * A host-signed-in agent CLI, used without an account.
   */
  agent?: string;
  model?: string;
  source?: "read" | "none";
  /**
   * The playbook the project wrote, replacing the registry's default.
   */
  playbook?: string;
  /**
   * The tools the project chose, replacing the registry's default.
   */
  tools?: string[];
}

/**
 * What a run of a built-in bot takes from the bot itself: the project's
 * override folded over the registry's defaults.
 */
export interface BuiltinBotSettings extends BuiltinBotOverride {
  bot: BuiltinBot;
}

/**
 * Reads a project's override of a built-in bot, or nothing.
 */
export type BuiltinBotOverrideReader = (
  projectId: number,
  handle: string,
) => Promise<BuiltinBotOverride | undefined>;

/**
 * What a job of a built-in bot is told of its memory (#Q5993): the section
 * of its preamble, read as the member the job runs as, or nothing when that
 * member may not read it. Filled by `@lore/chat`, which owns bot memories.
 */
export type BuiltinBotMemoryReader = (input: {
  projectId: number;
  handle: string;
  userId: string;
}) => Promise<string | undefined>;

/**
 * The built-in bots (#E240): `@lore` (interactive) and `@runner` (job-backed)
 * are pre-registered; a module registers its own from its constructor, so
 * Chat, Prompts and the web read one list without importing each other.
 *
 * - Every registered handle is reserved in every project (`BotService`).
 * - A prompt names the job-mode bot that runs it (`BuiltinPrompt.bot`);
 *   {@link jobBotOf} answers `runner` for a prompt that names none or names an
 *   unregistered or interactive one.
 * - A project's override (model, account, host, playbook, tools) is read
 *   through the reader `@lore/chat` registers ({@link registerOverrides}).
 */
export class BuiltinBotRegistry {
  /**
   * The built-in that answers in conversations.
   */
  public static readonly LORE = "lore";

  /**
   * The built-in that runs prompts as agent jobs: what a prompt naming no
   * bot runs as, and what every job session room was owned by before bots
   * other than it could own one.
   */
  public static readonly RUNNER = "runner";

  /**
   * The bot core's lander lands as (#Q5703): Plan registers it with
   * `land`, the prompt every Quest Flow landing job runs.
   */
  public static readonly LANDER = "lander";

  /**
   * `@lore`'s default playbook (#E249): when an answer is better shown as a
   * card than written. A project that writes its own in Settings > Bots
   * replaces it; the chat rules every turn reads keep the rule's core.
   */
  public static readonly LORE_PLAYBOOK = [
    "Show what prose does badly as a card, with `card_show`, under your words:",
    '- A proposal the member confirms (create this epic and its quests, file this quest, start an epic): first write what you found (the answer, the problem and its cause) and, for each quest, its title, what changes and how we know it is done. Then end with an `actions` card whose `title` is the question and whose buttons post what to do, rather than asking "shall I?" in prose. Then stop: the click comes back as their next message, and you act on it.',
    "- Figures you read with Lore's tools: a `stat`, a `table` or a `chart`, its `source` the tool you called. Never chart numbers you did not read.",
    "- The quests, epics or folios you point at: `ref` blocks, which show each one live.",
    "Explanations, summaries, advice and short answers stay prose. One card is usually enough.",
  ].join("\n");

  protected readonly alepha = $inject(Alepha);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly bots = new Map<string, BuiltinBot>();
  protected overrides?: BuiltinBotOverrideReader;
  protected memories?: BuiltinBotMemoryReader;

  constructor() {
    this.register({
      handle: BuiltinBotRegistry.LORE,
      name: "Lore",
      sprite: "lore",
      mode: "interactive",
      defaultPlaybook: BuiltinBotRegistry.LORE_PLAYBOOK,
    });
    this.register({
      handle: BuiltinBotRegistry.RUNNER,
      name: "Runner",
      sprite: "runner",
      mode: "job",
      needs: { capability: "prompts" },
    });
  }

  public register(bot: BuiltinBot): void {
    if (!/^[a-z0-9-]{2,32}$/.test(bot.handle)) {
      throw new AlephaError(`Bot handle '${bot.handle}' is not a handle`);
    }
    if (this.bots.has(bot.handle)) {
      throw new AlephaError(`Bot '${bot.handle}' is registered twice`);
    }
    this.bots.set(bot.handle, bot);
  }

  public get(handle: string | undefined | null): BuiltinBot | undefined {
    return handle ? this.bots.get(handle) : undefined;
  }

  public has(handle: string | undefined | null): boolean {
    return !!handle && this.bots.has(handle);
  }

  /**
   * The built-ins in registration order: `lore`, `runner`, then the modules'.
   */
  public all(): BuiltinBot[] {
    return [...this.bots.values()];
  }

  /**
   * Every registered handle: what no project bot may take.
   */
  public handles(): string[] {
    return [...this.bots.keys()];
  }

  /**
   * Every registered job-mode bot's handle: the bots that own job
   * sessions, `runner` first (#Q5857).
   */
  public jobHandles(): string[] {
    return this.all()
      .filter((bot) => bot.mode === "job")
      .map((bot) => bot.handle);
  }

  /**
   * Whether `handle` is a registered job-mode bot, one that can own a
   * project-shared job session.
   */
  public isJobBot(handle: string | undefined | null): boolean {
    return this.get(handle)?.mode === "job";
  }

  /**
   * The job-mode bot a run belongs to: `handle` when it is a registered
   * job-mode bot, else `runner`.
   */
  public jobBotOf(handle: string | undefined | null): string {
    return this.isJobBot(handle) ? handle! : BuiltinBotRegistry.RUNNER;
  }

  /**
   * The built-ins a project can use: their `needs` capability (and option)
   * on. `@lore` has no `needs`: whether it answers is the engine's. A
   * job-mode bot runs as prompt jobs, so it also needs `prompts` (#Q5704),
   * whatever else it names: `@triager` needs `plan` and `prompts`. A bot
   * whose `needs.repository` is set also needs a connected repository
   * (#Q5703, `@lander`), read once, and only when such a bot could
   * otherwise be used (it is a job-mode bot: Prompts on). `only` narrows
   * the answer to those handles, so a caller asking about one bot reads no
   * repository for another.
   */
  public async usable(
    projectId: number,
    only?: readonly string[],
  ): Promise<BuiltinBot[]> {
    const set = await this.security.capabilitiesOf(projectId);
    const prompts = this.security.hasCapability(set, "prompts");
    const candidates = only
      ? this.all().filter((bot) => only.includes(bot.handle))
      : this.all();
    const connected =
      prompts && candidates.some((bot) => bot.needs?.repository)
        ? !!(await this.alepha
            .inject(ProjectRepositoryService)
            .connectionOf(projectId))
        : false;
    return candidates.filter((bot) => {
      if (bot.mode === "job" && !prompts) return false;
      if (!bot.needs) return true;
      if (bot.needs.repository && !connected) return false;
      return bot.needs.option
        ? this.security.capabilityOption(
            set,
            bot.needs.capability,
            bot.needs.option,
          )
        : this.security.hasCapability(set, bot.needs.capability);
    });
  }

  /**
   * Whether the project can use the built-in `handle`.
   */
  public async usableIn(projectId: number, handle: string): Promise<boolean> {
    return (await this.usable(projectId, [handle])).length > 0;
  }

  /**
   * Where the project's overrides are read from: `@lore/chat`, once.
   */
  public registerOverrides(reader: BuiltinBotOverrideReader): void {
    if (this.overrides) {
      throw new AlephaError("A built-in bot override reader is registered");
    }
    this.overrides = reader;
  }

  /**
   * The project's override of a built-in, or nothing when it kept the
   * defaults or no reader is registered.
   */
  public async overrideOf(
    projectId: number,
    handle: string,
  ): Promise<BuiltinBotOverride | undefined> {
    if (!this.overrides || !this.has(handle)) return undefined;
    return this.overrides(projectId, handle);
  }

  /**
   * Where a job's memory section is read from: `@lore/chat`, once.
   */
  public registerMemory(reader: BuiltinBotMemoryReader): void {
    if (this.memories) {
      throw new AlephaError("A built-in bot memory reader is registered");
    }
    this.memories = reader;
  }

  /**
   * The memory section of a job the built-in `handle` runs, or nothing: no
   * such built-in, no reader, or a member who may not read folios.
   */
  public async memoryOf(
    input: Parameters<BuiltinBotMemoryReader>[0],
  ): Promise<string | undefined> {
    if (!this.memories || !this.has(input.handle)) return undefined;
    return this.memories(input);
  }

  /**
   * What a run of the built-in `handle` takes from the bot: the project's
   * override over the registry's default playbook and tools. Undefined
   * for an unregistered handle.
   */
  public async settingsOf(
    projectId: number,
    handle: string,
  ): Promise<BuiltinBotSettings | undefined> {
    const bot = this.get(handle);
    if (!bot) return undefined;
    const override = (await this.overrideOf(projectId, handle)) ?? {};
    const playbook = override.playbook?.trim() || bot.defaultPlaybook?.trim();
    const tools = override.tools?.length ? override.tools : bot.defaultTools;
    return {
      ...override,
      bot,
      playbook: playbook || undefined,
      tools: tools?.length ? tools : undefined,
    };
  }
}
