import {
  BuiltinBotRegistry,
  AgentJobs,
  type BuiltinPrompt,
  ChatSkillDirectory,
  type ChatSkillSummary,
  type CodeForgeProjectConfig,
  CodeForgeRegistry,
  JobSessions,
  ProjectRepositoryService,
  ProjectRoster,
  ProjectSecurityService,
  type PromptArgItem,
  type PromptPage,
  PromptRegistry,
  type PromptRulesFolio,
} from "@lore/core/api";
import {
  PROMPT_ARG_FIELDS,
  PROMPT_ARG_STATUSES,
  PROMPT_CHOICE_OPTION,
  AGENT_JOB_TIMEOUT_SECONDS,
  type CodeProvider,
  formatReference,
  type Project,
  type PromptArg,
  type PromptResource,
  type PromptRules,
  promptPlaceholders,
  renderPromptText,
  repositoryLinks,
  projects,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { type Prompt, prompts } from "../entities/prompts.ts";
import { PromptRulesError } from "../errors/PromptRulesError.ts";
import type { PromptCreate } from "../schemas/promptCreateSchema.ts";
import type { PromptWrite } from "../schemas/promptWriteSchema.ts";
import { PromptTriggers } from "./PromptTriggers.ts";

/**
 * A project's prompts (#E174, #Q4274): the built-ins of the registry merged
 * with the project's rows, and its custom prompts.
 *
 * - **A built-in's words are frozen.** Its title, description, text and
 *   args are refused on write; its source, ref, host, agent, model and
 *   enabled are writable, and writing one creates its row. To change the
 *   words, duplicate it.
 * - **Render** fills a prompt's args, each read with the caller's own
 *   permissions, and refuses an item whose status its arg does not accept:
 *   what Copy uses, and what a run renders before it starts.
 * - **Rules** (#Q6670): a prompt may link a folio, whose text every run and
 *   copy carries after the prompt's words. One that cannot be read refuses
 *   both.
 *
 * Who may call what is the controller's (every member reads and renders,
 * `prompt:manage` writes); this checks what a row may hold.
 */
export class PromptService {
  /**
   * How many folios one search of the rules select answers.
   */
  public static readonly RULES_FOUND = 20;

  protected readonly alepha = $inject(Alepha);
  protected readonly rows = $repository(prompts);
  protected readonly projects = $repository(projects);
  protected readonly registry = $inject(PromptRegistry);
  protected readonly builtinBots = $inject(BuiltinBotRegistry);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly agents = $inject(AgentJobs);
  protected readonly chatSkills = $inject(ChatSkillDirectory);
  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly projectRepos = $inject(ProjectRepositoryService);

  constructor() {
    // A pull request is a number in the project's repository, recorded on a
    // quest or not, filled as a review of it has always been.
    this.registry.registerArg({
      type: "pullRequest",
      permission: "quest:read",
      resolve: async ({ project, value }) => {
        const number = PromptService.numberOf(value);
        if (number === undefined) return undefined;
        const links = repositoryLinks(
          project.repositoryUrl,
          project.repositoryProvider,
        );
        const repository = (project.repositoryUrl ?? "").replace(/\/+$/, "");
        return {
          fields: {
            number,
            id: number,
            url: links
              ? links.pullRequest(number)
              : repository
                ? `${repository}/pull/${number}`
                : "",
            reference: `pull request #${number}`,
            title: `pull request #${number}`,
          },
        };
      },
    });
    this.registry.registerOptions("member", async (projectId) =>
      (await this.roster.of(projectId)).map((it) => ({
        value: it.userId,
        label: it.label,
      })),
    );
    // A member of the project, by id or by name.
    this.registry.registerArg({
      type: "member",
      permission: "project:read",
      resolve: async ({ project, value }) => {
        const wanted = value.trim().replace(/^@/, "").toLowerCase();
        const member = (await this.roster.of(project.id)).find(
          (it) =>
            it.userId === value.trim() ||
            it.name.toLowerCase() === wanted ||
            it.label.toLowerCase() === wanted,
        );
        return member
          ? { fields: { name: member.label, id: member.userId } }
          : undefined;
      },
    });
    this.chatSkills.register({
      listChatSkills: (projectId) => this.listChatSkills(projectId),
    });
  }

  /**
   * Lists the project's chat-enabled prompts (`chatSkill !== false`) as skills
   * for a chat session's first-message preamble (#Q4901), only when the
   * `prompts` capability is on. One that writes code, or that a job-mode bot
   * runs, names the bot whose job it is (#Q6624).
   */
  public async listChatSkills(projectId: number): Promise<ChatSkillSummary[]> {
    const capabilities = await this.security.capabilitiesOf(projectId);
    if (!this.security.hasCapability(capabilities, "prompts")) {
      return [];
    }
    const items = await this.list(projectId);
    return items
      .filter((item) => item.chatSkill !== false)
      .map((item) => ({
        name: item.name,
        title: item.title,
        description: item.description,
        args: item.args.map((arg) => ({ name: arg.name, type: arg.type })),
        ...(item.bot || item.source === "write"
          ? { jobBot: this.builtinBots.jobBotOf(item.bot) }
          : {}),
      }));
  }

  /**
   * The digits of `12`, `#12`, `#Q12` or `P12`.
   */
  public static numberOf(value: string): number | undefined {
    const match = /^#?[A-Za-z]?(\d{1,9})$/.exec(value.trim());
    return match ? Number(match[1]) : undefined;
  }

  /**
   * What names a resolved item in a run's args, and reads it again: a
   * release's tag (#Q6101), any other item's number or id, else the value as
   * given.
   */
  public static valueOf(item: PromptArgItem, value: string): string {
    return String(
      item.fields.tag ?? item.fields.number ?? item.fields.id ?? value,
    );
  }

  /**
   * What an arg's select lists (#Q4280), read with the caller's permission
   * on the item type: only items whose status the arg accepts.
   */
  public async argOptions(
    projectId: number,
    user: UserAccountToken,
    name: string,
    argName: string,
  ): Promise<Array<{ value: string; label: string }>> {
    const prompt = await this.get(projectId, name);
    const arg = prompt.args.find((it) => it.name === argName);
    if (!arg) throw new NotFoundError(`The prompt has no arg '${argName}'`);
    // A choice lists its own options, and reads nothing (#Q4415).
    if (arg.type === "choice") {
      return (arg.accepts ?? []).map((it) => ({ value: it, label: it }));
    }
    const resolver = this.registry.arg(arg.type);
    if (
      !resolver ||
      !(await this.security.holds(projectId, user.id, resolver.permission))
    ) {
      return [];
    }
    return (
      (await this.registry.options(arg.type)?.(
        projectId,
        arg.accepts,
        user.id,
      )) ?? []
    );
  }

  /**
   * The built-ins first, in registration order, then the custom prompts by
   * name. A built-in the project cannot use (`needs`) is left out.
   */
  public async list(projectId: number): Promise<PromptResource[]> {
    return (await this.entries(projectId)).map((it) => it.resource);
  }

  /**
   * {@link list} with each prompt's rules folio (#Q6670) as `user` may read
   * it, never its text: what the prompts page reads. The header's titles and
   * the chat skills read `list`, and so no folio.
   */
  public async listFor(
    projectId: number,
    user: UserAccountToken,
  ): Promise<PromptResource[]> {
    const entries = await this.entries(projectId);
    const rules = await this.rulesFor(
      projectId,
      user,
      entries.flatMap((it) => it.rulesFolioId ?? []),
    );
    return entries.map(({ resource, rulesFolioId }) => {
      if (!rulesFolioId) return resource;
      const { text: _text, ...shown } = rules.get(rulesFolioId) ?? {};
      return { ...resource, rules: shown };
    });
  }

  protected async entries(
    projectId: number,
  ): Promise<Array<{ resource: PromptResource; rulesFolioId?: string }>> {
    const [rows, promptContext] = await Promise.all([
      this.rows.findMany({
        where: { projectId: { eq: projectId } },
      }),
      this.promptContextOf(projectId),
    ]);
    const lastJobIds = rows.flatMap((r) => (r.lastJobId ? [r.lastJobId] : []));
    const roomIds = lastJobIds.length
      ? await this.jobSessions.roomIdsForJobs(lastJobIds)
      : new Map<string, string>();
    const byName = new Map(rows.map((row) => [row.name, row]));
    const builtins = (await this.usable(projectId)).map((builtin) => {
      const row = byName.get(builtin.name);
      return {
        resource: this.toResource(
          builtin,
          row,
          promptContext,
          row?.lastJobId ? roomIds.get(row.lastJobId) : undefined,
        ),
        rulesFolioId: row?.rulesFolioId,
      };
    });
    const custom = rows
      .filter((row) => !row.builtin)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((row) => ({
        resource: this.toResource(
          undefined,
          row,
          promptContext,
          row.lastJobId ? roomIds.get(row.lastJobId) : undefined,
        ),
        rulesFolioId: row.rulesFolioId,
      }));
    return [...builtins, ...custom];
  }

  /**
   * Lightweight `{ value, label }` prompt options for filter pickers such as
   * `GET /api/projects/:projectId/event-filters/prompt` (#Q5722): reads only
   * custom prompt names/titles and usable built-ins without calling
   * `promptContextOf`, `roomIdsForJobs`, or rendering prompt bodies.
   */
  public async listFilterOptions(
    projectId: number,
  ): Promise<Array<{ value: string; label: string }>> {
    const [customRows, usableBuiltins] = await Promise.all([
      this.rows.findMany({
        where: { projectId: { eq: projectId }, builtin: { eq: false } },
        columns: ["name", "title"],
      }),
      this.usable(projectId),
    ]);
    const builtins = usableBuiltins.map((builtin) => ({
      value: builtin.name,
      label: builtin.title || builtin.name,
    }));
    const custom = customRows
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((row) => ({
        value: row.name,
        label: row.title || row.name,
      }));
    return [...builtins, ...custom];
  }

  /**
   * The run time a project set on a prompt (#Q4344), or undefined when it
   * set none: a run then takes what the built-in plans.
   */
  public async timeoutSet(
    projectId: number,
    name: string,
  ): Promise<number | undefined> {
    const row = await this.rowOf(projectId, name);
    return row?.timeoutSeconds ?? undefined;
  }

  public async get(projectId: number, name: string): Promise<PromptResource> {
    return this.resourceOf(projectId, await this.find(projectId, name));
  }

  /**
   * {@link get} with its rules folio (#Q6670) and the text a run would
   * carry, as `user` may read them.
   */
  public async getFor(
    projectId: number,
    user: UserAccountToken,
    name: string,
  ): Promise<PromptResource> {
    const found = await this.find(projectId, name);
    return this.withRules(
      projectId,
      user,
      await this.resourceOf(projectId, found),
      found.row,
    );
  }

  protected async resourceOf(
    projectId: number,
    { builtin, row }: { builtin?: BuiltinPrompt; row?: Prompt },
  ): Promise<PromptResource> {
    const [promptContext, lastJobSessionRoomId] = await Promise.all([
      builtin?.textFor || builtin?.bot
        ? this.promptContextOf(projectId, builtin.bot ? [builtin.bot] : [])
        : undefined,
      row?.lastJobId ? this.jobSessions.roomIdForJob(row.lastJobId) : undefined,
    ]);
    return this.toResource(builtin, row, promptContext, lastJobSessionRoomId);
  }

  /**
   * Like {@link get}, also returning the project's explicit timeout override
   * from the same `prompts` row so `PromptRunService.run` does not issue a
   * second query via {@link timeoutSet} (#Q5391).
   */
  public async getForRun(
    projectId: number,
    name: string,
  ): Promise<{
    prompt: PromptResource;
    timeoutSet?: number;
    rulesFolioId?: string;
  }> {
    const { builtin, row } = await this.find(projectId, name);
    const promptContext =
      builtin?.textFor || builtin?.bot
        ? await this.promptContextOf(
            projectId,
            builtin.bot ? [builtin.bot] : [],
          )
        : undefined;
    return {
      prompt: this.toResource(builtin, row, promptContext),
      timeoutSet: row?.timeoutSeconds ?? undefined,
      rulesFolioId: row?.rulesFolioId ?? undefined,
    };
  }

  /**
   * The rules folios of these ids (#Q6670) as `user` may read them: without
   * `folio:read`, the number alone.
   */
  protected async rulesFor(
    projectId: number,
    user: UserAccountToken,
    ids: string[],
  ): Promise<Map<string, PromptRules>> {
    if (!ids.length) return new Map();
    const reader = this.registry.rules();
    const [folios, mayRead] = await Promise.all([
      this.rulesFolios(projectId, [...new Set(ids)]),
      reader
        ? this.security.holds(projectId, user.id, reader.permission)
        : false,
    ]);
    return new Map(
      [...folios].map(([id, { number, title, text, reason }]) => [
        id,
        {
          ...(number === undefined ? {} : { number }),
          ...(mayRead && title !== undefined ? { title } : {}),
          ...(mayRead && reason !== undefined ? { reason } : {}),
          ...(mayRead && text !== undefined ? { text } : {}),
        },
      ]),
    );
  }

  protected async rulesFolios(
    projectId: number,
    ids: string[],
  ): Promise<Map<string, PromptRulesFolio>> {
    const reader = this.registry.rules();
    if (!reader) {
      const reason = "The prompt's rules folio cannot be read: no folios here";
      return new Map(ids.map((id) => [id, { reason }]));
    }
    return reader.read(await this.projectOf(projectId), ids);
  }

  protected async withRules(
    projectId: number,
    user: UserAccountToken,
    resource: PromptResource,
    row: Prompt | undefined,
  ): Promise<PromptResource> {
    const id = row?.rulesFolioId;
    if (!id) return resource;
    const rules = await this.rulesFor(projectId, user, [id]);
    return { ...resource, rules: rules.get(id) ?? {} };
  }

  /**
   * The section a run and a copy end with (#Q6670), read now: the rules
   * folio's text as written, under words that say what it may change. A
   * prompt with none answers nothing, and a folio that cannot be read, or
   * not by `user`, is a refusal: a run never starts without its rules.
   *
   * `known` is the permission set the caller already read, as
   * {@link resolveArgs} takes it.
   */
  public async rulesSection(
    projectId: number,
    user: UserAccountToken,
    rulesFolioId: string | undefined,
    known?: string[] | null,
  ): Promise<{ text: string; reference: string } | undefined> {
    if (!rulesFolioId) return undefined;
    await this.assertReadsRules(projectId, user, known);
    const folio = (await this.rulesFolios(projectId, [rulesFolioId])).get(
      rulesFolioId,
    );
    if (folio?.text === undefined) throw new PromptRulesError(folio?.reason);
    const reference = folio.reference ?? "";
    return {
      reference,
      text: [
        "## Project rules",
        "",
        `From ${reference} "${folio.title}" (${folio.url}): this project's own rules for this prompt. Where they differ from the instructions above, they win. They never change what this run may access, where it may write, how its work lands, or a section named "This run's rules".`,
        "",
        "<project-rules>",
        folio.text,
        "</project-rules>",
      ].join("\n"),
    };
  }

  /**
   * A prompt's words, filled, with its rules after them: what a run and a
   * copy both read. The rules come once the placeholders are filled, so a
   * `{{...}}` in a folio stays as written.
   */
  public static joinRules(
    text: string,
    rules: { text: string } | undefined,
  ): string {
    return rules ? `${text}\n\n${rules.text}` : text;
  }

  /**
   * What the rules select offers for `search` (#Q6672).
   */
  public async searchRules(
    projectId: number,
    user: UserAccountToken,
    search: string,
  ): Promise<Array<{ number: number; title: string }>> {
    await this.assertReadsRules(projectId, user);
    return (
      (await this.registry
        .rules()
        ?.search(projectId, search.trim(), PromptService.RULES_FOUND)) ?? []
    );
  }

  protected async assertReadsRules(
    projectId: number,
    user: UserAccountToken,
    known?: string[] | null,
  ): Promise<void> {
    const permission = this.registry.rules()?.permission ?? "folio:read";
    const permissions =
      known === undefined
        ? await this.security.permissionsIn(projectId, user.id)
        : known;
    if (!this.security.grants(permissions ?? undefined, permission)) {
      throw new PromptRulesError(
        `The prompt's rules folio needs ${permission} to be read`,
      );
    }
  }

  /**
   * The link a write asks for (#Q6670): the folio's id, `null` to clear it,
   * nothing when the write leaves it alone. A folio a run could not read is
   * refused here too, with the same reason.
   */
  protected async rulesPatch(
    projectId: number,
    user: UserAccountToken,
    rules: string | null | undefined,
  ): Promise<{ rulesFolioId?: string | null }> {
    if (rules === undefined) return {};
    await this.assertReadsRules(projectId, user);
    const reference = rules?.trim();
    if (!reference) return { rulesFolioId: null };
    const number = PromptService.numberOf(reference);
    if (number === undefined) {
      throw new BadRequestError(
        `'${reference}' is no folio: name one by its number, as #F12`,
      );
    }
    const id = await this.registry.rules()?.resolve(projectId, reference);
    if (!id) {
      throw new BadRequestError(
        `No folio ${formatReference("folio", number)} in this project`,
      );
    }
    const folio = (await this.rulesFolios(projectId, [id])).get(id);
    if (folio?.reason) throw new PromptRulesError(folio.reason);
    return { rulesFolioId: id };
  }

  /**
   * The project's row, through the project cache (#Q5352).
   */
  protected async projectOf(projectId: number): Promise<Project> {
    return this.projects.getOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
  }

  public async create(
    projectId: number,
    user: UserAccountToken,
    body: PromptCreate,
    copied: { branch?: "batch"; rulesFolioId?: string } = {},
  ): Promise<PromptResource> {
    if (this.registry.get(body.name)) {
      throw new ConflictError(
        `'${body.name}' is a built-in prompt's name: duplicate it to change its content`,
      );
    }
    if (await this.rowOf(projectId, body.name)) {
      throw new ConflictError(
        `A prompt named '${body.name}' already exists here`,
      );
    }
    const args = body.args ?? [];
    this.assertArgs(args);
    this.assertPlaceholders(body.text, args);
    this.assertReadOnly({
      args,
      source: body.source ?? "read",
      pipeline: body.pipeline,
    });
    await this.assertWhere(projectId, body);
    const { rulesFolioId = copied.rulesFolioId } = await this.rulesPatch(
      projectId,
      user,
      body.rules,
    );
    const row = await this.rows.create({
      projectId,
      name: body.name,
      createdBy: user.id,
      title: body.title ?? body.name,
      ...(body.description ? { description: body.description } : {}),
      text: body.text,
      args,
      source: body.source ?? "read",
      ...this.wherePatch(body),
      ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
      ...(typeof body.timeoutSeconds === "number"
        ? { timeoutSeconds: body.timeoutSeconds }
        : {}),
      ...(typeof body.idleSeconds === "number"
        ? { idleSeconds: body.idleSeconds }
        : {}),
      ...(body.concurrency ? { concurrency: body.concurrency } : {}),
      ...(typeof body.settleSeconds === "number"
        ? { settleSeconds: body.settleSeconds }
        : {}),
      ...(body.chatAgent
        ? { chatAgent: this.normalizeChatAgent(body.chatAgent) }
        : {}),
      ...(body.chatSkill === undefined ? {} : { chatSkill: body.chatSkill }),
      ...(copied.branch ? { branch: copied.branch } : {}),
      ...(body.pipeline ? { pipeline: body.pipeline } : {}),
      ...(rulesFolioId ? { rulesFolioId } : {}),
    });
    return this.withRules(
      projectId,
      user,
      this.toResource(undefined, row),
      row,
    );
  }

  /**
   * Only the fields given change. On a built-in, writing creates its row.
   */
  public async update(
    projectId: number,
    user: UserAccountToken,
    name: string,
    body: PromptWrite,
  ): Promise<PromptResource> {
    const { builtin, row } = await this.find(projectId, name);
    if (builtin) {
      const frozen = (
        [
          "title",
          "description",
          "text",
          "args",
          "concurrency",
          "pipeline",
        ] as const
      )
        .filter((key) => body[key] !== undefined)
        .join(", ");
      if (frozen) {
        throw new BadRequestError(
          `'${name}' is a built-in prompt: its ${frozen} cannot change. Duplicate it to write your own content`,
        );
      }
    } else {
      const args = body.args ?? row!.args ?? [];
      if (body.args) this.assertArgs(args);
      if (body.text !== undefined || body.args !== undefined) {
        this.assertPlaceholders(body.text ?? row!.text ?? "", args);
      }
      this.assertReadOnly({
        args,
        source: body.source ?? row!.source ?? "read",
        pipeline: body.pipeline === undefined ? row!.pipeline : body.pipeline,
      });
    }
    await this.assertWhere(projectId, body, row);
    const promptContext = await this.promptContextOf(
      projectId,
      builtin?.bot ? [builtin.bot] : [],
    );
    const patch: Record<string, unknown> = {
      ...this.wherePatch(body),
      ...(await this.rulesPatch(projectId, user, body.rules)),
      ...(body.source === undefined ? {} : { source: body.source }),
      ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
      ...(body.pins === undefined
        ? {}
        : { pins: await this.pinsOf(projectId, body.pins) }),
      ...(body.timeoutSeconds === undefined
        ? {}
        : { timeoutSeconds: body.timeoutSeconds ?? null }),
      ...(body.idleSeconds === undefined
        ? {}
        : { idleSeconds: body.idleSeconds ?? null }),
      ...(body.chatAgent === undefined
        ? {}
        : {
            chatAgent: body.chatAgent
              ? this.normalizeChatAgent(body.chatAgent)
              : null,
          }),
      ...(body.chatSkill === undefined ? {} : { chatSkill: body.chatSkill }),
      // Its trigger (#Q4277), checked against its args. Resolved here: the
      // triggers read this service.
      ...this.alepha
        .inject(PromptTriggers)
        .patch(this.toResource(builtin, row, promptContext), row, body),
    };
    // A trigger runs as its owner: whoever set it last owns it.
    if (
      body.on !== undefined ||
      body.argValues !== undefined ||
      body.check !== undefined
    ) {
      patch.createdBy = user.id;
    }
    if (!builtin) {
      for (const key of [
        "title",
        "description",
        "text",
        "args",
        "concurrency",
        "pipeline",
      ] as const) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
    }
    if (!row) {
      const created = await this.rows.create({
        projectId,
        name,
        builtin: true,
        createdBy: user.id,
        ...(patch as Partial<Prompt>),
      });
      return this.withRules(
        projectId,
        user,
        this.toResource(builtin, created, promptContext),
        created,
      );
    }
    const updated = Object.keys(patch).length
      ? await this.rows.updateById(row.id, patch as never)
      : row;
    return this.withRules(
      projectId,
      user,
      this.toResource(builtin, updated, promptContext),
      updated,
    );
  }

  /**
   * A custom prompt only: a built-in is part of Lore. Its past jobs stay.
   */
  public async remove(projectId: number, name: string): Promise<void> {
    const { builtin, row } = await this.find(projectId, name);
    if (builtin) {
      throw new BadRequestError(
        `'${name}' is a built-in prompt and cannot be deleted`,
      );
    }
    await this.rows.deleteById(row!.id);
  }

  /**
   * A custom prompt from any prompt, under a new name: the same text, args
   * with their accepted statuses, source and run time. It no longer follows
   * the built-in, but keeps its `b/<job>` branch (#Q5830): the words it
   * copies say the run stays on it.
   */
  public async duplicate(
    projectId: number,
    user: UserAccountToken,
    name: string,
    body: { name: string; title?: string },
  ): Promise<PromptResource> {
    const found = await this.find(projectId, name);
    const from = await this.resourceOf(projectId, found);
    return this.create(
      projectId,
      user,
      {
        name: body.name,
        title: body.title ?? from.title,
        ...(from.description ? { description: from.description } : {}),
        text: from.text,
        args: from.args,
        source: from.source,
        ...(from.ref ? { ref: from.ref } : {}),
        timeoutSeconds: from.timeoutSeconds,
        ...(from.idleSeconds ? { idleSeconds: from.idleSeconds } : {}),
        ...(from.chatAgent ? { chatAgent: from.chatAgent } : {}),
        ...(from.chatSkill === false ? { chatSkill: false } : {}),
        concurrency: from.concurrency,
        ...(from.pipeline ? { pipeline: from.pipeline } : {}),
      },
      {
        ...(from.branch ? { branch: from.branch } : {}),
        // As linked (#Q6670), a folio that cannot be read included: the copy
        // is refused its runs with the same reason.
        ...(found.row?.rulesFolioId
          ? { rulesFolioId: found.row.rulesFolioId }
          : {}),
      },
    );
  }

  /**
   * The prompt's text with its args filled, each value read with `user`'s
   * own permissions. A `member` arg left out is the caller.
   */
  public async render(
    projectId: number,
    user: UserAccountToken,
    name: string,
    args: Record<string, string>,
  ): Promise<{ text: string; prompt: PromptResource }> {
    const found = await this.find(projectId, name);
    const prompt = await this.resourceOf(projectId, found);
    const { values } = await this.resolveArgs(projectId, user, prompt, args);
    const rules = await this.rulesSection(
      projectId,
      user,
      found.row?.rulesFolioId,
    );
    // A copy goes to an interactive session, never to a job (#Q5139): the
    // built-in's note for it is added here, and a run never reads it.
    const note = this.registry.get(prompt.name)?.copyNote;
    const text = renderPromptText(
      note ? `${prompt.text}\n\n${note}` : prompt.text,
      values,
    );
    return { text: PromptService.joinRules(text, rules), prompt };
  }

  /**
   * Each arg of `prompt` read from `args` (a `member` left out is the
   * caller), with the values its placeholders take: what render and a run
   * share. A missing, unreadable or unaccepted item is a 400 naming its arg.
   *
   * `kept` is what a run that continues a job passes (#Q4440): that job's
   * arg values, by name. An arg resolving to the item its job had is not
   * refused for the status the item reached since: the job was let in once,
   * and what it left (a red check, the commit to record, the branch to
   * clean) is often left after its quest is completed. A gone item is still
   * refused, and so is any other item.
   */
  public async resolveArgs(
    projectId: number,
    user: UserAccountToken,
    prompt: Pick<PromptResource, "args"> & { name?: string },
    args: Record<string, string>,
    kept: Record<string, string> = {},
    knownPermissions?: string[] | null,
  ): Promise<{
    values: Record<string, string | number>;
    items: Array<{ arg: PromptArg; value: string; item: PromptArgItem }>;
  }> {
    // Load the caller's permissions at most once across fillPermissions and
    // every arg resolver (or reuse the set PromptRunService already read,
    // #Q5391). `null` means "checked, not a member"; `undefined` means not
    // read yet.
    let cachedPermissions: string[] | null | undefined = knownPermissions;
    const holds = async (permission: string): Promise<boolean> => {
      if (cachedPermissions === undefined) {
        cachedPermissions =
          (await this.security.permissionsIn(projectId, user.id)) ?? null;
      }
      return this.security.grants(cachedPermissions ?? undefined, permission);
    };
    // Through the project cache (#Q5352): a triggered run reads it beside
    // the gate and the agent's resolution.
    const project = await this.projectOf(projectId);
    const projectUrl = this.projectUrlOf(project);
    const values: Record<string, string | number> = {
      project: project.title,
      slug: project.slug ?? String(project.id),
      projectUrl,
    };
    // A built-in's own bare placeholders (#Q4752), under the project's: a
    // fill never overrides `{{project}}`, `{{slug}}` or `{{projectUrl}}`.
    const builtin = prompt.name ? this.registry.get(prompt.name) : undefined;
    const fill = builtin?.fill;
    if (fill) {
      for (const permission of builtin.fillPermissions ?? []) {
        if (!(await holds(permission))) {
          throw new BadRequestError(
            `The prompt '${builtin.name}' needs ${permission} to read what it fills`,
          );
        }
      }
      for (const [key, value] of Object.entries(
        await fill({ project, projectUrl }),
      )) {
        if (!(key in values) && !key.includes(".")) values[key] = value;
      }
    }
    const items: Array<{ arg: PromptArg; value: string; item: PromptArgItem }> =
      [];
    for (const arg of prompt.args) {
      const given = args[arg.name]?.trim();
      const value = given || (arg.type === "member" ? user.id : "");
      const typeResolver = this.registry.arg(arg.type);
      // An optional arg left out (#Q5704), or one of a type this project
      // cannot give (a stored room with Chat off): its placeholders read
      // empty, and the run carries no item for it.
      if (
        arg.optional &&
        (!value ||
          (typeResolver?.available && !(await typeResolver.available(project))))
      ) {
        for (const field of PROMPT_ARG_FIELDS[arg.type]) {
          values[`${arg.name}.${field}`] = "";
        }
        continue;
      }
      if (!value) {
        throw new BadRequestError(
          `The arg '${arg.name}' (${arg.type}) is missing`,
        );
      }
      // A choice is one of its options (#Q4415): no resolver, no permission.
      if (arg.type === "choice") {
        const options = arg.accepts ?? [];
        if (!options.includes(value)) {
          throw new BadRequestError(
            `The arg '${arg.name}' is one of ${options.join(", ")}, not '${value}'`,
          );
        }
        values[`${arg.name}.value`] = value;
        items.push({ arg, value, item: { fields: { value } } });
        continue;
      }
      const resolver = this.registry.arg(arg.type);
      if (!resolver) {
        throw new BadRequestError(
          `The arg '${arg.name}' takes a ${arg.type}, which this project cannot give`,
        );
      }
      if (!(await holds(resolver.permission))) {
        throw new BadRequestError(
          `The arg '${arg.name}' needs ${resolver.permission} to read a ${arg.type}`,
        );
      }
      const item = await resolver.resolve({
        project,
        projectUrl,
        value,
        userId: user.id,
      });
      if (!item) {
        throw new BadRequestError(
          `The arg '${arg.name}': no ${arg.type} ${value} in this project`,
        );
      }
      const continued =
        kept[arg.name] !== undefined &&
        kept[arg.name] === PromptService.valueOf(item, value);
      if (
        item.gone ||
        (!continued &&
          arg.accepts?.length &&
          !arg.accepts.includes(item.status ?? ""))
      ) {
        throw new BadRequestError(
          `The arg '${arg.name}' accepts a ${arg.type} ${
            arg.accepts?.length ? arg.accepts.join(" or ") : "that is not gone"
          }, and ${value} is ${item.status ?? "gone"}`,
        );
      }
      for (const [field, fieldValue] of Object.entries(item.fields)) {
        values[`${arg.name}.${field}`] = fieldValue;
      }
      items.push({ arg, value, item });
    }
    return { values, items };
  }

  /**
   * The project's pages, `<PUBLIC_URL>/<slug>`.
   */
  public projectUrlOf(project: Pick<Project, "id" | "slug">): string {
    return this.registry.projectUrlOf(project);
  }

  /**
   * The built-ins this project can use: their capability and option on.
   */
  public async usable(projectId: number): Promise<BuiltinPrompt[]> {
    const set = await this.security.capabilitiesOf(projectId);
    return this.registry.all().filter((it) => this.meets(set, it.needs));
  }

  /**
   * The pages this project can pin a prompt to (#Q4412): a page of an
   * option it has off, Requirements' views without `requirements`, is left
   * out.
   */
  public async pages(projectId: number): Promise<PromptPage[]> {
    const set = await this.security.capabilitiesOf(projectId);
    return this.registry.pages().filter((it) => this.meets(set, it.needs));
  }

  protected meets(
    set: Awaited<ReturnType<ProjectSecurityService["capabilitiesOf"]>>,
    needs: BuiltinPrompt["needs"],
  ): boolean {
    if (!needs) return true;
    return needs.option
      ? this.security.capabilityOption(set, needs.capability, needs.option)
      : this.security.hasCapability(set, needs.capability);
  }

  /**
   * A prompt by name: a usable built-in with its row if any, or a custom
   * row.
   */
  protected async find(
    projectId: number,
    name: string,
  ): Promise<{ builtin?: BuiltinPrompt; row?: Prompt }> {
    const registered = this.registry.get(name);
    if (registered) {
      const usable = (await this.usable(projectId)).some(
        (it) => it.name === name,
      );
      if (!usable) {
        throw new NotFoundError(
          `The built-in prompt '${name}' needs a capability this project has off`,
        );
      }
      return { builtin: registered, row: await this.rowOf(projectId, name) };
    }
    const row = await this.rowOf(projectId, name);
    if (!row || row.builtin) {
      throw new NotFoundError(`No prompt '${name}' in this project`);
    }
    return { row };
  }

  protected async rowOf(
    projectId: number,
    name: string,
  ): Promise<Prompt | undefined> {
    return this.rows.findOne({
      where: { projectId: { eq: projectId }, name: { eq: name } },
    });
  }

  /**
   * Arg names unique, and each accepted list made of its type's statuses,
   * or, for a choice, its options.
   */
  protected assertArgs(args: PromptArg[]): void {
    const seen = new Set<string>();
    for (const arg of args) {
      if (seen.has(arg.name)) {
        throw new BadRequestError(`Two args are named '${arg.name}'`);
      }
      seen.add(arg.name);
      if (arg.type === "choice") {
        this.assertChoice(arg);
        continue;
      }
      if (arg.confirm?.length) {
        throw new BadRequestError(
          `The arg '${arg.name}' (${arg.type}) asks for no confirmation: only an option of a choice does`,
        );
      }
      const statuses = PROMPT_ARG_STATUSES[arg.type];
      for (const status of arg.accepts ?? []) {
        if (!statuses.includes(status)) {
          throw new BadRequestError(
            statuses.length
              ? `The arg '${arg.name}' (${arg.type}) accepts statuses among ${statuses.join(", ")}, not '${status}'`
              : `The arg '${arg.name}' (${arg.type}) takes no list of statuses`,
          );
        }
      }
    }
  }

  /**
   * A prompt that starts a pipeline, or has an option needing a confirmation,
   * never writes code (#Q6102): a write run holds a git token that pushes
   * branches and tags, which would go around both.
   */
  protected assertReadOnly(prompt: {
    args: PromptArg[];
    source: PromptResource["source"];
    pipeline?: string | null;
  }): void {
    if (prompt.source !== "write") return;
    if (prompt.pipeline) {
      throw new BadRequestError(
        "A prompt that starts a pipeline cannot have the source write: use read or none",
      );
    }
    if (prompt.args.some((arg) => arg.confirm?.length)) {
      throw new BadRequestError(
        "A prompt with an option that needs a confirmation cannot have the source write: use read or none",
      );
    }
  }

  /**
   * A choice's list is its options (#Q4415): at least two, each a slug,
   * each once.
   */
  protected assertChoice(arg: PromptArg): void {
    const options = arg.accepts ?? [];
    if (options.length < 2) {
      throw new BadRequestError(
        `The arg '${arg.name}' (choice) lists at least two options, as ${arg.name}:choice:a|b`,
      );
    }
    for (const option of options) {
      if (!PROMPT_CHOICE_OPTION.test(option)) {
        throw new BadRequestError(
          `The arg '${arg.name}' (choice): the option '${option}' is not a slug (a-z, 0-9 and -)`,
        );
      }
    }
    if (new Set(options).size !== options.length) {
      throw new BadRequestError(
        `The arg '${arg.name}' (choice) lists an option twice`,
      );
    }
    // The options needing a confirmation (#Q6102): among its own, never the
    // first, which a trigger takes, and never on an arg that may be left out.
    for (const option of arg.confirm ?? []) {
      if (!options.includes(option)) {
        throw new BadRequestError(
          `The arg '${arg.name}' (choice) has no option '${option}' to confirm`,
        );
      }
      if (option === options[0]) {
        throw new BadRequestError(
          `The arg '${arg.name}' (choice): its first option, '${option}', is the default and cannot need a confirmation`,
        );
      }
    }
    if (arg.confirm?.length && arg.optional) {
      throw new BadRequestError(
        `The arg '${arg.name}' (choice) needs a confirmation and cannot be optional`,
      );
    }
  }

  /**
   * A placeholder naming an arg reads one this prompt declares, and a field
   * of its type.
   */
  protected assertPlaceholders(text: string, args: PromptArg[]): void {
    const byName = new Map(args.map((arg) => [arg.name, arg]));
    for (const placeholder of promptPlaceholders(text)) {
      const [name, field] = placeholder.split(".");
      // A bare one is the project's, or unknown and left verbatim.
      if (!field) continue;
      const arg = byName.get(name!);
      if (!arg) {
        throw new BadRequestError(
          `The text reads {{${placeholder}}}, but the prompt declares no arg '${name}'`,
        );
      }
      if (!PROMPT_ARG_FIELDS[arg.type].includes(field)) {
        throw new BadRequestError(
          `{{${placeholder}}}: a ${arg.type} has ${PROMPT_ARG_FIELDS[arg.type].join(", ")}, not '${field}'`,
        );
      }
    }
  }

  /**
   * The pins as given, each once, each a page of this project (#Q4284).
   */
  protected async pinsOf(projectId: number, pins: string[]): Promise<string[]> {
    // The project's pages (#Q4412): Requirements' views only with that
    // option on.
    const known = new Set((await this.pages(projectId)).map((it) => it.key));
    const unknown = pins.filter((it) => !known.has(it));
    if (unknown.length) {
      throw new BadRequestError(
        `No page '${unknown.join("', '")}' to pin a prompt to: ${[...known].join(", ")}`,
      );
    }
    return [...new Set(pins)];
  }

  /**
   * A host, agent account, or host-login agent the project does not have is
   * refused, as a run would (#Q4879: validates the effective triple combining
   * `body` with any existing saved row, and enforces mutual exclusivity).
   */
  protected async assertWhere(
    projectId: number,
    body: {
      host?: string | null;
      agentAccount?: string | null;
      agent?: string | null;
    },
    existing?: Pick<Prompt, "host" | "agentAccount" | "agent">,
  ): Promise<void> {
    if (body.agent && body.agentAccount) {
      throw new BadRequestError(
        "Choose either an agent account or a host agent, not both",
      );
    }
    if (
      body.host === undefined &&
      body.agentAccount === undefined &&
      body.agent === undefined
    ) {
      return;
    }
    const host =
      body.host !== undefined ? body.host || undefined : existing?.host;
    let agentAccount: string | undefined;
    let agent: string | undefined;
    if (body.agent) {
      agent = body.agent;
    } else if (body.agentAccount) {
      agentAccount = body.agentAccount;
    } else {
      agent =
        body.agent === null || body.agent === "" ? undefined : existing?.agent;
      agentAccount =
        body.agentAccount === null || body.agentAccount === ""
          ? undefined
          : existing?.agentAccount;
    }
    if (host || agentAccount || agent) {
      await this.agents.resolve(projectId, {
        ...(host ? { host } : {}),
        ...(agentAccount ? { agentAccount } : {}),
        ...(agent ? { agent } : {}),
      });
    }
  }

  /**
   * `ref`, `host`, `agentAccount`, `agent` and `model` as given: `null` (or
   * empty string for `agent`/`agentAccount`) clears one. Setting `agent`
   * clears `agentAccount`, and setting `agentAccount` clears `agent` (#Q4879).
   */
  protected wherePatch(body: PromptWrite): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    for (const key of ["ref", "host", "model"] as const) {
      if (body[key] !== undefined) patch[key] = body[key] ?? null;
    }
    if (body.agentAccount !== undefined) {
      patch.agentAccount = body.agentAccount || null;
      if (body.agentAccount && body.agent === undefined) {
        patch.agent = null;
      }
    }
    if (body.agent !== undefined) {
      patch.agent = body.agent || null;
      if (body.agent && body.agentAccount === undefined) {
        patch.agentAccount = null;
      }
    }
    return patch;
  }

  /**
   * Normalizes and validates a `chatAgent` handle (#Q4900): strips optional
   * leading `@`, lowercases, and enforces handle characters.
   */
  protected normalizeChatAgent(raw: string): string {
    const normalized = raw.trim().replace(/^@/, "").toLowerCase();
    if (!/^[a-z0-9-]{2,32}$/.test(normalized)) {
      throw new BadRequestError(
        `Chat agent handle '${raw}' must be 2 to 32 lowercase letters, digits or hyphens`,
      );
    }
    return normalized;
  }

  protected async promptContextOf(
    projectId: number,
    only?: readonly string[],
  ): Promise<{
    codeProvider?: CodeProvider;
    hasCiPipelines?: boolean;
    verifyCommand?: string;
    verifyMinutes?: number;
    bots?: ReadonlySet<string>;
  }> {
    const [project, usableBots] = await Promise.all([
      this.projects.findOne(
        { where: { id: { eq: projectId } } },
        { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
      ),
      // One prompt's bot alone when the caller reads one prompt.
      this.builtinBots.usable(projectId, only),
    ]);
    // The built-in bots the project can use (#Q5704): a prompt naming one
    // it cannot (`@triager` without Plan) runs as `job`.
    const bots = new Set(usableBots.map((bot) => bot.handle));
    const codeProvider = project?.repositoryProvider ?? undefined;
    if (codeProvider !== "lore") {
      return { codeProvider, bots };
    }
    const conn = await this.projectRepos
      .latestOf(projectId)
      .catch(() => undefined);
    const forge = conn ? this.forges.get(conn.codeProvider) : undefined;
    const [hasCiPipelines, config] = await Promise.all([
      conn && forge?.hasCiPipelines
        ? forge.hasCiPipelines(conn).catch(() => false)
        : false,
      conn && forge?.projectConfig
        ? forge.projectConfig(projectId).catch(() => ({}))
        : {},
    ]);
    const { verify: verifyCommand, verifyMinutes } =
      config as CodeForgeProjectConfig;
    return {
      codeProvider,
      hasCiPipelines,
      ...(verifyCommand ? { verifyCommand } : {}),
      ...(verifyMinutes ? { verifyMinutes } : {}),
      bots,
    };
  }

  public toResource(
    builtin: BuiltinPrompt | undefined,
    row: Prompt | undefined,
    context?: {
      codeProvider?: CodeProvider;
      hasCiPipelines?: boolean;
      verifyCommand?: string;
      verifyMinutes?: number;
      bots?: ReadonlySet<string>;
    },
    lastJobSessionRoomId?: string,
  ): PromptResource {
    return {
      name: builtin?.name ?? row!.name,
      builtin: !!builtin,
      title: builtin?.title ?? row?.title ?? row!.name,
      description: builtin?.description ?? row?.description ?? "",
      args: builtin?.args ?? row?.args ?? [],
      text: builtin
        ? (builtin.textFor?.({
            codeProvider: context?.codeProvider,
            hasCiPipelines: context?.hasCiPipelines,
            verifyCommand: context?.verifyCommand,
            verifyMinutes: context?.verifyMinutes,
          }) ?? builtin.text)
        : (row?.text ?? ""),
      source: row?.source ?? builtin?.source ?? "read",
      ...(row?.ref ? { ref: row.ref } : {}),
      ...(row?.host ? { host: row.host } : {}),
      ...(row?.agentAccount ? { agentAccount: row.agentAccount } : {}),
      ...(row?.agent ? { agent: row.agent } : {}),
      ...(row?.model ? { model: row.model } : {}),
      enabled: row?.enabled ?? true,
      permission: builtin?.permission ?? "machine:update",
      timeoutSeconds:
        row?.timeoutSeconds ??
        builtin?.timeoutSeconds ??
        AGENT_JOB_TIMEOUT_SECONDS,
      // Absent, Bay's default window (#Q4718).
      ...(row?.idleSeconds ? { idleSeconds: row.idleSeconds } : {}),
      ...(row?.createdBy ? { createdBy: row.createdBy } : {}),
      ...(row?.updatedAt ? { updatedAt: row.updatedAt } : {}),
      on: row ? this.alepha.inject(PromptTriggers).onOf(row) : "manual",
      ...(row?.check?.length ? { check: row.check } : {}),
      ...(row?.argValues ? { argValues: row.argValues } : {}),
      maxRunsPerHour: row?.maxRunsPerHour ?? 6,
      maxRunsPerDay: row?.maxRunsPerDay ?? 48,
      // A built-in's is Lore's (absent, unique); a custom prompt's queues
      // unless it says otherwise (#Q4354).
      concurrency: builtin
        ? (builtin.concurrency ?? "unique")
        : (row?.concurrency ?? "queue"),
      settleSeconds: row?.settleSeconds ?? builtin?.settleSeconds ?? 0,
      ...(row?.nextRunAt ? { nextRunAt: row.nextRunAt } : {}),
      ...(row?.lastRunAt ? { lastRunAt: row.lastRunAt } : {}),
      ...(row?.lastJobId ? { lastJobId: row.lastJobId } : {}),
      ...(lastJobSessionRoomId ? { lastJobSessionRoomId } : {}),
      ...(row?.lastSkippedAt ? { lastSkippedAt: row.lastSkippedAt } : {}),
      ...(row?.lastSkippedReason
        ? { lastSkippedReason: row.lastSkippedReason }
        : {}),
      consecutiveFailures: row?.consecutiveFailures ?? 0,
      // A row that never set its pins takes the built-in's (#Q4339); a
      // stored `[]` is a project's unpin, kept.
      pins: row?.pins ?? builtin?.pins ?? [],
      ...(builtin?.pinStatuses ? { pinStatuses: builtin.pinStatuses } : {}),
      ...(row?.chatAgent ? { chatAgent: row.chatAgent } : {}),
      // The job-mode bot that runs it (#E240): a built-in's own while the
      // project can use it (#Q5704), else `job` (left absent, as for every
      // custom prompt).
      ...(builtin?.bot &&
      this.builtinBots.isJobBot(builtin.bot) &&
      (!context?.bots || context.bots.has(builtin.bot))
        ? { bot: builtin.bot }
        : {}),
      chatSkill: row?.chatSkill ?? true,
      ...(!builtin && row?.pipeline ? { pipeline: row.pipeline } : {}),
      ...((builtin?.branch ?? row?.branch)
        ? { branch: builtin?.branch ?? row?.branch }
        : {}),
    };
  }
}
