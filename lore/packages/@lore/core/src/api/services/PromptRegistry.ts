import { $inject, Alepha, AlephaError } from "alepha";

import type { ProjectEvent } from "../entities/projectEvents.ts";
import type { Project } from "../entities/projects.ts";
import type { CapabilityKey } from "../schemas/capabilityKeySchema.ts";
import type { CodeProvider } from "../schemas/codeProviderSchema.ts";
import type { PromptArg } from "../schemas/promptArgSchema.ts";
import type { PromptJobCause } from "../schemas/promptJobCauseSchema.ts";
import type { PromptResource } from "../schemas/promptResourceSchema.ts";
import type {
  PromptArgType,
  PromptCheck,
  PromptConcurrency,
  PromptSource,
} from "../schemas/promptValues.ts";
import { PROMPT_NAME_PATTERN } from "../schemas/promptValues.ts";
import type { AgentJobRequest } from "./AgentJobs.ts";

/**
 * The built-in prompts and what fills their args (#E174, #Q4274), each
 * registered on the server by the module that owns it: Plan registers the
 * ten built-ins of the epic and the epic, quest and feedback args; core the
 * pull request and member args.
 *
 * A built-in's text is frozen: a project configures it (source, where it
 * runs, enabled) without copying it, and duplicates it to change its words.
 * Its name is reserved in every project.
 */
export class PromptRegistry {
  protected readonly alepha = $inject(Alepha);
  protected readonly prompts = new Map<string, BuiltinPrompt>();
  protected readonly resolvers = new Map<PromptArgType, PromptArgResolver>();
  protected readonly optionLists = new Map<PromptArgType, PromptArgOptions>();
  protected readonly pageMap = new Map<string, PromptPage>();
  protected readonly checks = new Map<
    PromptCheck,
    (projectId: number) => Promise<boolean>
  >();
  protected readonly counts = new Map<
    PromptCheck,
    (projectId: number) => Promise<number>
  >();
  protected rulesReader?: PromptRulesReader;

  /**
   * The project's URL in Lore, what a prompt's `{{projectUrl}}` takes: part
   * of the contract (#E175), since Plan renders its own prompts with it.
   */
  public projectUrlOf(project: Pick<Project, "id" | "slug">): string {
    const base = String(this.alepha.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
    return `${base}/${project.slug ?? project.id}`;
  }

  public register(prompt: BuiltinPrompt): void {
    if (!PROMPT_NAME_PATTERN.test(prompt.name)) {
      throw new AlephaError(`Prompt name '${prompt.name}' is not a slug`);
    }
    if (this.prompts.has(prompt.name)) {
      throw new AlephaError(`Prompt '${prompt.name}' is registered twice`);
    }
    this.prompts.set(prompt.name, prompt);
  }

  public get(name: string): BuiltinPrompt | undefined {
    return this.prompts.get(name);
  }

  /**
   * The built-ins in registration order.
   */
  public all(): BuiltinPrompt[] {
    return [...this.prompts.values()];
  }

  public registerArg(resolver: PromptArgResolver): void {
    if (this.resolvers.has(resolver.type)) {
      throw new AlephaError(
        `Prompt arg type '${resolver.type}' is registered twice`,
      );
    }
    this.resolvers.set(resolver.type, resolver);
  }

  public arg(type: PromptArgType): PromptArgResolver | undefined {
    return this.resolvers.get(type);
  }

  /**
   * What an arg's select lists (#Q4280): the items of its type, among the
   * statuses it accepts. One per type, by the module that owns the items.
   */
  public registerOptions(type: PromptArgType, list: PromptArgOptions): void {
    if (this.optionLists.has(type)) {
      throw new AlephaError(
        `Prompt arg options '${type}' are registered twice`,
      );
    }
    this.optionLists.set(type, list);
  }

  public options(type: PromptArgType): PromptArgOptions | undefined {
    return this.optionLists.get(type);
  }

  /**
   * What reads a prompt's rules folio (#Q6670), registered once by the
   * module that owns folios: the engine imports none of them.
   */
  public registerRules(reader: PromptRulesReader): void {
    if (this.rulesReader) {
      throw new AlephaError("The prompts' rules reader is registered twice");
    }
    this.rulesReader = reader;
  }

  public rules(): PromptRulesReader | undefined {
    return this.rulesReader;
  }

  /**
   * A page a prompt can be pinned to (#Q4284), registered by the module
   * that owns the page: Plan the quest, epic and feedback lists and views,
   * Ship the error list and an error's view. A pin naming no registered page is refused.
   */
  public registerPage(page: PromptPage): void {
    if (this.pageMap.has(page.key)) {
      throw new AlephaError(`Prompt page '${page.key}' is registered twice`);
    }
    this.pageMap.set(page.key, page);
  }

  /**
   * The pinnable pages in registration order.
   */
  public pages(): PromptPage[] {
    return [...this.pageMap.values()];
  }

  /**
   * A source a triggered run's `check` asks (#Q4277), one per module that
   * owns it: Plan's feedback, quests and epics, Ship's errors. A plain
   * query, asked before any job is queued.
   */
  public registerCheck(
    source: PromptCheck,
    has: (projectId: number) => Promise<boolean>,
  ): void {
    if (this.checks.has(source)) {
      throw new AlephaError(`Prompt check '${source}' is registered twice`);
    }
    this.checks.set(source, has);
  }

  public check(
    source: PromptCheck,
  ): ((projectId: number) => Promise<boolean>) | undefined {
    return this.checks.get(source);
  }

  /**
   * How many items a check's source holds (#Q5887), for what a run says it
   * covers. Optional per source, and never what decides that a run starts:
   * {@link check} is.
   */
  public registerCount(
    source: PromptCheck,
    count: (projectId: number) => Promise<number>,
  ): void {
    if (this.counts.has(source)) {
      throw new AlephaError(`Prompt count '${source}' is registered twice`);
    }
    this.counts.set(source, count);
  }

  public count(
    source: PromptCheck,
  ): ((projectId: number) => Promise<number>) | undefined {
    return this.counts.get(source);
  }
}

/**
 * A page a prompt can be pinned to (#Q4284): its key, its label, and the
 * type of the item it gives, which fills the prompt's arg of that type. A
 * list page gives nothing.
 */
export interface PromptPage {
  key: string;
  label: string;
  gives?: PromptArgType;
  /**
   * The capability and option a project needs for the page to exist, as a
   * built-in's `needs`: a page of an option that is off is not offered.
   */
  needs?: { capability: CapabilityKey; option?: string };
}

/**
 * A built-in prompt, as its module registers it.
 */
export interface BuiltinPrompt {
  /**
   * A slug, reserved in every project: `work-quest`.
   */
  name: string;
  title: string;
  description: string;
  args: PromptArg[];
  /**
   * Its own source; a project may change it on the prompt.
   */
  source: PromptSource;
  /**
   * What a run needs beyond `machine:read`, held by its starter.
   */
  permission: string;
  /**
   * A run's time (#Q4439): absent, every agent job's 4 h
   * (`AGENT_JOB_TIMEOUT_SECONDS`). Only a prompt that works a whole set
   * names one, `AGENT_JOB_LONG_TIMEOUT_SECONDS`.
   */
  timeoutSeconds?: number;
  /**
   * The branch a write run on no single quest or epic works on (#Q5816,
   * epic #E247): `batch`, one `b/<job>` branch for the whole run, one
   * commit per quest, recorded on each quest it accepts so the Lander finds
   * it. Absent, such a run starts on a local `scratch/job-*` branch it never
   * pushes. Set by the built-ins that accept quests without being pinned to
   * one: `work-loose-quests`, `work-feedback`, `dependency-update`.
   */
  branch?: "batch";
  /**
   * What a second run of the same args does while one runs (#Q4354):
   * absent, `unique`. A built-in that reads a whole set each run (triage,
   * loose quests) says `queue`.
   */
  concurrency?: PromptConcurrency;
  /**
   * How long a triggered run whose event fills no item waits after a
   * burst's first event, so the burst lands in one run (#Q4501). Seconds,
   * absent 0: at once. A project may change it on the prompt.
   */
  settleSeconds?: number;
  /**
   * The pages it is pinned to until a project sets its own (#Q4339), by
   * page key: a view whose item fills its arg, or a list for a prompt that
   * takes none. A project that unpins it from every page keeps none.
   */
  pins?: string[];
  /**
   * Optional per-page item status filter for pinned menus (#Q5401): maps a
   * page key (for example `"epic"`) to the item statuses on which this
   * prompt is offered when pinned to that page. Lets a prompt with no arg of
   * the page's type (`land`) show only on matching statuses,
   * and lets a prompt whose arg accepts wider statuses (`work-epic`) narrow
   * its pinned menu without restricting manual or triggered runs.
   */
  pinStatuses?: Record<string, string[]>;
  /**
   * The capability and option a project needs to use it: a built-in the
   * project cannot use is absent from its list and refused by render.
   */
  needs?: { capability: CapabilityKey; option?: string };
  /**
   * The job-mode bot that runs it (#E240), by handle, registered on
   * `BuiltinBotRegistry`: its runs are that bot's sessions in Agents mode,
   * its launcher lists it, and that bot's project override applies. Absent
   * (or not a registered job-mode bot), `job`.
   */
  bot?: string;
  /**
   * The words, with `{{project}}`, `{{slug}}`, `{{projectUrl}}` and
   * `{{<arg>.<field>}}` placeholders. English: its words name the tools it
   * calls.
   */
  text: string;
  /**
   * Optional forge-aware text builder (#Q5444): when present, `PromptService`
   * resolves the prompt's text with the project's `codeProvider` so Lore-hosted
   * projects instruct agents to use `pr_*` MCP tools instead of `gh`. `text`
   * remains the default fallback for direct readers without a project context.
   */
  textFor?: (context: {
    codeProvider?: CodeProvider;
    hasCiPipelines?: boolean;
    /**
     * The project's `verify` command (#Q5851, #Q6183):
     * a prompt names it rather than leaving the check to AGENTS.md.
     */
    verifyCommand?: string;
    /**
     * How long that check may take on Lore CI when it is several jobs
     * (#Q6588): the landing run waits as long.
     */
    verifyMinutes?: number;
  }) => string;
  /**
   * What a copy of it says that a run of it does not (#Q5139): appended to
   * the text `render` answers (Copy, `prompt_render`, `lore prompt render`),
   * which an interactive session pastes, and never to an agent job's. A work
   * prompt's tells the session to record its own usage, which a job must
   * not: Lore records a job's from its agent's totals.
   */
  copyNote?: string;
  /**
   * Bare placeholders it fills from the project itself, at each render and
   * run (#Q4752): for a built-in with no arg whose words still need the
   * project's items, `test-stale-use-cases`' stale use cases and env block.
   * A placeholder it answers that the text does not read is ignored, and
   * one the text reads that it does not answer is left verbatim. A project
   * that duplicates the built-in keeps the words, not this.
   */
  fill?: (
    context: Omit<PromptArgContext, "value">,
  ) => Promise<Record<string, string | number>>;
  /**
   * What a caller needs to read what `fill` answers, as an arg's resolver
   * says it: each is checked before `fill` runs, and a caller missing one
   * is refused, naming it.
   */
  fillPermissions?: string[];
  /**
   * What only the server knows, added to a run of it (#Q4275): its key's
   * pin, its workspace, the items it is given, a refusal. Absent, the run
   * is the rendered text under Lore's preamble and nothing more.
   */
  prepare?: (context: PromptRunContext) => Promise<PromptRunPlan>;
  /**
   * Whether an event its trigger listens to is one for it (#Q4331), asked
   * before anything else, so an event it declines plans no run and records
   * no skip: `work-loose-quests` hears `quest.created` for a quest under no
   * epic and not tagged `needs-human` only. Absent, every event is.
   */
  acceptsEvent?: (event: ProjectEvent) => Promise<boolean>;
  /**
   * Loop until done (#Q5818): asked when a run of it SUCCEEDED and its
   * prompt has an enabled trigger row, with the run's args and its job id
   * followed by those of the runs it auto-continued.
   * `true` starts the next run at once, through the row's gate, with the
   * same args. Absent, a run never chains. Plan's `work-loose-quests` and
   * `work-epic` say yes while the run completed a quest and work is left.
   */
  chain?: (context: {
    projectId: number;
    jobIds: string[];
    args: Record<string, string>;
  }) => Promise<boolean>;
  /**
   * No built-in waits for an answer in its session: a question goes where a
   * person finds it, and the run ends.
   */
  oneShot: true;
}

/**
 * What a project and a caller resolve an arg's value against.
 */
export interface PromptArgContext {
  project: Project;
  /**
   * The address of the project's pages: `<PUBLIC_URL>/<slug>`.
   */
  projectUrl: string;
  /**
   * The value as given: a number, a reference (`#Q12`), a member's name or
   * id, or a room name / `"personal"`.
   */
  value: string;
  /**
   * The caller or trigger owner's user id when known, so resolvers such as
   * `room` can filter private rooms and resolve `"personal"` (#Q4900).
   */
  userId?: string;
}

/**
 * One arg type's reader: the permission a caller needs to read the item, and
 * the item itself, or nothing when it does not exist.
 */
export interface PromptArgResolver {
  type: PromptArgType;
  permission: string;
  resolve(context: PromptArgContext): Promise<PromptArgItem | undefined>;
  /**
   * Whether this project can give the type at all (a `room` needs Chat on).
   * An OPTIONAL arg of a type the project cannot give is left out, its value
   * ignored, so a schedule that stored one keeps running (#Q5704); a
   * required one is refused as before.
   */
  available?(project: Project): Promise<boolean>;
  /**
   * Why an event may not fill this arg with this item, or nothing (#Q4277):
   * a quest tagged `needs-human` or born of outside text nobody confirmed,
   * an item no member trusted. A recorded skip, never a run.
   */
  triggerRefusal?(
    projectId: number,
    value: string,
    promptName?: string,
  ): Promise<string | undefined>;
}

/**
 * What reads the folios that hold a project's rules for its prompts
 * (#Q6670).
 */
export interface PromptRulesReader {
  /**
   * What a caller needs to link a folio, to read its title and text, and to
   * run or copy a prompt that has one.
   */
  permission: string;
  /**
   * The id a reference (`#F12`, `12`) names in this project, or nothing
   * when it is no reference or names no folio.
   */
  resolve(projectId: number, reference: string): Promise<string | undefined>;
  /**
   * Each linked folio, by id: its text, or the reason a run cannot read it.
   * Every id asked for is answered.
   */
  read(
    project: Pick<Project, "id" | "slug">,
    ids: string[],
  ): Promise<Map<string, PromptRulesFolio>>;
  /**
   * The project's folios a prompt may link, by number or by title, the last
   * changed first and `limit` at most (#Q6672).
   */
  search(
    projectId: number,
    query: string,
    limit: number,
  ): Promise<Array<{ number: number; title: string }>>;
}

/**
 * A rules folio as its reader answers it: `text`, or `reason` when a run
 * cannot read it. One that left the project has the reason alone.
 */
export interface PromptRulesFolio {
  number?: number;
  reference?: string;
  title?: string;
  url?: string;
  text?: string;
  reason?: string;
}

/**
 * An item an arg resolved to: its status, whether it is gone (a deleted or
 * shelved item is never accepted), and the fields its placeholders read.
 */
export interface PromptArgItem {
  status?: string;
  gone?: boolean;
  fields: Record<string, string | number>;
}

/**
 * What a built-in's `prepare` is given for one run (#Q4275).
 */
export interface PromptRunContext {
  projectId: number;
  startedBy: string;
  prompt: PromptResource;
  /**
   * The prompt's text with its args filled, without Lore's preamble.
   */
  text: string;
  items: Array<{ arg: PromptArg; value: string; item: PromptArgItem }>;
  cause: PromptJobCause;
  /**
   * The source the prompt settled, before the built-in changes it.
   */
  source: NonNullable<AgentJobRequest["source"]>;
}

/**
 * What a built-in changes of a run's job, what it does once the job is
 * queued, and the items it left out.
 */
export type PromptRunPlan = Partial<
  Pick<
    AgentJobRequest,
    | "prompt"
    | "questNumber"
    | "feedbackNumber"
    | "feedbackNumbers"
    | "epicNumber"
    | "errorId"
    | "workspace"
    | "timeoutSeconds"
    | "source"
    | "untrusted"
    | "covers"
    | "subjectType"
    | "subjectId"
  >
> & {
  after?: (jobId: string) => Promise<void>;
  skipped?: number[];
};

/**
 * An arg type's select: the project's items, newest first, among the
 * statuses an arg accepts (absent: every one but gone).
 */
export type PromptArgOptions = (
  projectId: number,
  accepts: string[] | undefined,
  userId?: string,
) => Promise<Array<{ value: string; label: string }>>;
