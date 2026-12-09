import { SearchController } from "@lore/core/api";
import { DashboardTools, JobTools, ProjectTools } from "@lore/core/mcp";
import { EpicController } from "@lore/plan/api";
import {
  EpicTools,
  FeedbackTools,
  QuestTools,
  ReleaseTools,
} from "@lore/plan/mcp";
import { PromptTools } from "@lore/prompts/mcp";
import { FolioTools } from "@lore/remember/mcp";
import {
  DeployTools,
  MonitorTools,
  ProjectErrorTools,
  StackTools,
} from "@lore/ship/mcp";
import { $inject, Alepha } from "alepha";
import { McpServerProvider, type ToolPrimitive } from "alepha/mcp";
import type { ActionPrimitive } from "alepha/server";

import { assistantToolGates } from "./assistantToolGates.ts";
import { LoreAgentMemoryController } from "./LoreAgentMemoryController.ts";
import { LoreAiDocsController } from "./LoreAiDocsController.ts";

/**
 * The assistant's tools (#Q3208, #Q3209, #Q4631).
 *
 * The tools are Lore's own MCP tools, offered as they are (#E117): no
 * wrapper, no change to a name or a schema. Search is `SearchController`'s
 * `$action`, which `$ai` takes directly.
 *
 * Two sets, by what the vendor's models handle (`AiProvider.largeToolsets`):
 *
 * - **The short list** ({@link inProject}, {@link writes}): twenty-seven
 *   reads and twenty writes, hand-picked for a small model (Workers AI),
 *   which picks worse past about twenty-five tools.
 * - **Every MCP tool** ({@link extended} after the short list) on a vendor
 *   that handles a long list, as Claude does from Lore's MCP every day: the
 *   chat reaches what an MCP client reaches, but for {@link EXCLUDED}.
 *
 * What a member is offered of either is what their rank lets them run:
 * `assistantToolGates.ts`, generated from the gates each tool's handler
 * runs, never a table written here. The gates decide what the model is
 * OFFERED, never what may run: a call runs the tool as the turn's user,
 * and the action's gate decides.
 *
 * Declaration order is what the vendor sees, and it stays stable so the
 * vendor caches it: the short list first, then the others in the MCP's
 * order. Which writes wait on a card is {@link needsConfirmation}.
 * `assistant-mcp-parity.spec.ts` fails on a tool that is neither offered
 * nor excluded with its reason.
 */
export class LoreAiToolset {
  protected readonly alepha = $inject(Alepha);

  /*
   * Why an MCP tool is never offered to a chat agent, on any vendor
   * (#Q4297, #Q4631). Each exclusion states its reason, for the owner to
   * revise.
   */
  public static readonly HOST =
    "Reaches into a host, a job or a deployed copy's settings, or reads a stack's logs: stays on its page.";
  public static readonly SECRET =
    "Mints, rotates or deletes a credential, or lists them: never through a chat.";
  public static readonly TOO_BIG =
    "Returns every epic with its description, with no argument to narrow it: getEpicRefs is offered in its place, and epic_get reads one.";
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
  public static readonly TRUST =
    "Trusts a pull request's text for agents (#Q4233): a member decides it on the page, never a model reading that text.";

  /**
   * Every MCP tool a chat agent is never offered, with the reason.
   * `assistant-mcp-parity.spec.ts` fails on a tool that is neither offered
   * nor listed here, so a new `$tool` is offered on a large-toolset vendor
   * unless it is listed.
   */
  public static readonly EXCLUDED: Record<string, string> = {
    agent_hosts: LoreAiToolset.HOST,
    app_instance_create: LoreAiToolset.HOST,
    app_instance_delete: LoreAiToolset.HOST,
    app_instance_update: LoreAiToolset.HOST,
    channel_delete: LoreAiToolset.AGENTS,
    channel_update: LoreAiToolset.AGENTS,
    chat_agent_create: LoreAiToolset.AGENTS,
    chat_agent_delete: LoreAiToolset.AGENTS,
    chat_agent_update: LoreAiToolset.AGENTS,
    chat_message_list: LoreAiToolset.ROOM,
    chat_message_send: LoreAiToolset.ROOM,
    chat_room_list: LoreAiToolset.ROOM,
    epic_list: LoreAiToolset.TOO_BIG,
    feedback_attachment_get: LoreAiToolset.FILES,
    feedback_comment_add: LoreAiToolset.REPORTER,
    folio_attachment_add: LoreAiToolset.FILES,
    github_connect: LoreAiToolset.FORGE,
    github_disconnect: LoreAiToolset.FORGE,
    github_install: LoreAiToolset.FORGE,
    host_default_deploy: LoreAiToolset.HOST,
    host_jobs: LoreAiToolset.HOST,
    host_stats: LoreAiToolset.HOST,
    inbox_list: LoreAiToolset.CROSS,
    inbox_read: LoreAiToolset.CROSS,
    job_cancel: LoreAiToolset.HOST,
    job_poke: LoreAiToolset.HOST,
    persona_create: LoreAiToolset.REDEPLOYS,
    persona_delete: LoreAiToolset.REDEPLOYS,
    persona_signin_url: LoreAiToolset.SECRET,
    persona_update: LoreAiToolset.REDEPLOYS,
    project_list: LoreAiToolset.CROSS,
    project_capability_set: LoreAiToolset.SETTINGS,
    project_merge: LoreAiToolset.CROSS,
    prompt_create: LoreAiToolset.AGENTS,
    prompt_delete: LoreAiToolset.AGENTS,
    prompt_duplicate: LoreAiToolset.AGENTS,
    prompt_pause_all: LoreAiToolset.AGENTS,
    prompt_resume_all: LoreAiToolset.AGENTS,
    prompt_update: LoreAiToolset.AGENTS,
    pull_request_trust: LoreAiToolset.TRUST,
    quest_attachment_add: LoreAiToolset.FILES,
    quest_attachment_get: LoreAiToolset.FILES,
    sigil_create: LoreAiToolset.SECRET,
    sigil_delete: LoreAiToolset.SECRET,
    sigil_list: LoreAiToolset.SECRET,
    sigil_rotate: LoreAiToolset.SECRET,
    stack_logs: LoreAiToolset.HOST,
    subscription_set: LoreAiToolset.AGENTS,
    threshold_set: LoreAiToolset.AGENTS,
    usecase_run_attachment_add: LoreAiToolset.FILES,
  };

  /**
   * The deploys, rollbacks and workflow runs a chat agent is offered behind
   * a card, on a large-toolset vendor (#Q4631): the owner's answer, so
   * "deploy main" works from a room. The card says what runs and where;
   * the member who asked approves it, and the action's gate decides. The
   * host, job and credential tools stay in {@link EXCLUDED}.
   */
  public static readonly CARDED: ReadonlySet<string> = new Set([
    "deploy_start",
    "deploy_rollback",
    "stack_deploy",
    "stack_rollback",
    "workflow_run",
    "workflow_rerun",
    "workflow_cancel",
  ]);

  /**
   * The three tables, built on first read and kept (#Q3398).
   *
   * No tool class and no controller is a field: a field would make each one
   * injected by this service, created at boot through the assistant, so none
   * could be a pure controller created on its first request. They are
   * resolved here, the first time the assistant or its access check asks.
   */
  protected built?: {
    inProject: LoreAiTool[];
    writes: LoreAiTool[];
    extended: LoreAiTool[];
  };

  /**
   * The short list's reads, each offered when the member's rank passes its
   * gates and its capability is on.
   *
   * Lore cuts a tool result at 12 KB on a small model, so every tool here
   * was measured on project 1, the largest real project (2026-11-09): each
   * stays under 10 KB in typical use. Hence `project_info`, not
   * `project_context` (which inlines pinned folios), and `getEpicRefs`, not
   * `epic_list`.
   */
  public get inProject(): LoreAiTool[] {
    return this.tables().inProject;
  }

  /**
   * The writes a member does most from the web (#Q3210), offered like the
   * reads. Since #Q4611 most run at once, and only the entries marked
   * `confirm` wait on a card ({@link needsConfirmation}): a delete, a
   * release's publish, a feedback into another project and a prompt's run
   * (#Q4512). A deploy is offered beyond the short list only, behind its
   * card ({@link CARDED}).
   *
   * `quest_update` is offered whole, every field of its schema: the card
   * shows each one the call sets. A comment needs `quest:update`, not
   * `quest:read`: that is what `createQuestComment`'s gate requires.
   */
  public get writes(): LoreAiTool[] {
    return this.tables().writes;
  }

  protected tables(): NonNullable<LoreAiToolset["built"]> {
    this.built ??= this.build();
    return this.built;
  }

  protected build(): NonNullable<LoreAiToolset["built"]> {
    const projectTools = this.alepha.inject(ProjectTools);
    const dashboardTools = this.alepha.inject(DashboardTools);
    const questTools = this.alepha.inject(QuestTools);
    const epicTools = this.alepha.inject(EpicTools);
    const folioTools = this.alepha.inject(FolioTools);
    const releaseTools = this.alepha.inject(ReleaseTools);
    const feedbackTools = this.alepha.inject(FeedbackTools);
    const promptTools = this.alepha.inject(PromptTools);
    const monitorTools = this.alepha.inject(MonitorTools);
    const errorTools = this.alepha.inject(ProjectErrorTools);
    const jobTools = this.alepha.inject(JobTools);
    const deployTools = this.alepha.inject(DeployTools);
    const stackTools = this.alepha.inject(StackTools);
    const epicController = this.alepha.inject(EpicController);
    const searchController = this.alepha.inject(SearchController);
    const docsController = this.alepha.inject(LoreAiDocsController);

    const inProject: LoreAiTool[] = [
      { tool: projectTools.project_info },
      { tool: questTools.quest_list },
      { tool: questTools.quest_get },
      {
        // Not `epic_list`, which returns every epic with its description: 842 KB
        // on project 1 (2026-11-09, 118 epics), 26 times what `$ai` keeps of a
        // tool result, with no argument to narrow it. This index is the same
        // epics as id, number, title and status.
        tool: epicController.getEpicRefs,
      },
      { tool: epicTools.epic_get },
      { tool: folioTools.folio_search },
      { tool: folioTools.folio_get },
      { tool: releaseTools.release_list },
      { tool: releaseTools.release_get },
      { tool: feedbackTools.feedback_list },
      { tool: feedbackTools.feedback_get },
      {
        // The member's own projects that accept feedback (#Q3971): where
        // `feedback_submit` may file. Gated on sign-in only, no project.
        tool: feedbackTools.feedback_targets,
      },
      { tool: searchController.search },
      {
        // Lore's own guides, for a how-to (#Q3212).
        tool: docsController.searchDocs,
      },
      {
        // The project's dashboards and their cards (#Q4213): what the board
        // shows is read with the tools of the module that owns the numbers.
        tool: dashboardTools.dashboard_list,
      },
      { tool: dashboardTools.dashboard_metric_catalog },
      { tool: dashboardTools.dashboard_card_list },
      // How the project's apps run (#Q4235): reads only. A deploy or a
      // rollback is offered beyond the short list, behind its card.
      { tool: monitorTools.monitor_list },
      { tool: monitorTools.monitor_get },
      {
        // Inside a run, the trusted groups only (#Q4233): a run is pinned to
        // its room's project, and `listProjectErrors` holds a pinned call to
        // the groups a member trusted, as it does a job key's.
        tool: errorTools.error_list,
      },
      {
        // One error whole, by id (#Q4565): "this error" on its page, which
        // `error_list` may never reach. Refused on an untrusted group, as
        // the list hides one, with what Lore counted of it.
        tool: errorTools.error_get,
      },
      { tool: jobTools.job_list },
      { tool: jobTools.job_get },
      { tool: deployTools.deploy_status },
      { tool: stackTools.stack_list },
      { tool: stackTools.stack_get },
    ];

    const writes: LoreAiTool[] = [
      { tool: questTools.quest_create },
      { tool: questTools.quest_comment_add },
      { tool: questTools.quest_update },
      { tool: questTools.quest_complete },
      { tool: folioTools.folio_create },
      // #Q4297: the actions a member asked the chat for and was sent back
      // to the page. The no-delete rule became deletes behind a card, as
      // the owner decided; the rest run at once since #Q4611.
      { tool: questTools.quest_accept },
      { tool: questTools.quest_shelve },
      // "Assign this to Alice" (#Q4819): a todo quest stays todo.
      { tool: questTools.quest_assign },
      {
        tool: questTools.quest_delete,
        confirm: true,
      },
      { tool: epicTools.epic_create },
      {
        tool: releaseTools.release_publish,
        confirm: true,
      },
      { tool: feedbackTools.feedback_accept },
      { tool: feedbackTools.feedback_reject },
      {
        tool: folioTools.folio_delete,
        confirm: true,
      },
      {
        // A card added or changed on a dashboard (#Q4213), shared by every
        // member. Removing and reordering stay on the board.
        tool: dashboardTools.dashboard_card_add,
      },
      { tool: dashboardTools.dashboard_card_update },
      {
        // The one write that may leave the run's project (#Q3971): a
        // feedback into a project the member belongs to with Support on,
        // which the tool and the action check whatever the model passes.
        // Its gate holds no `$ownsProject`: feedback is open to outsiders,
        // so this room's rank says nothing about it.
        tool: feedbackTools.feedback_submit,
        confirm: true,
      },
      {
        // A run of one of the project's prompts (#Q4512), behind its card:
        // the member who asked approves it, and the
        // action checks `host:read` and the prompt's own permission as
        // that member. Writing or pausing a prompt stays on its page.
        tool: promptTools.prompt_run,
        confirm: true,
      },
      {
        // A folio's update (#Q4547), last so the tools before it keep the
        // order the vendor caches. It runs at once (#Q4611): the folio's
        // history keeps the body it replaced. A table's rows are not
        // reached by it, and their tools stay out.
        tool: folioTools.folio_update,
      },
      // An epic's body, and the review that records what was changed in
      // its plan (#Q4845): what applying a review answer writes, from the
      // epic's Review tab. Last, as above. Two more on a list already past
      // the twenty-five a small model handles best: without them applying
      // an answer does nothing on Workers AI.
      { tool: epicTools.epic_update },
      { tool: epicTools.epic_review_create },
    ];

    // Every other MCP tool, in the MCP's order (#Q4631): offered on a
    // vendor that handles a long tool list, but for the excluded.
    const listed = new Set(
      [...inProject, ...writes].map((entry) => this.nameOf(entry)),
    );
    const extended: LoreAiTool[] = this.alepha
      .inject(McpServerProvider)
      .getTools()
      .filter(
        (tool) =>
          !listed.has(tool.name) && !(tool.name in LoreAiToolset.EXCLUDED),
      )
      // A tool that declares it destroys something waits on a card, as
      // the short list's deletes do since #Q4297: a delete, a table's
      // column set with the values under it. So does a deploy, a rollback
      // or a workflow run ({@link CARDED}).
      .map((tool) =>
        tool.options.annotations?.destructiveHint === true ||
        LoreAiToolset.CARDED.has(tool.name)
          ? { tool, confirm: true as const }
          : { tool },
      );

    return { inProject, writes, extended };
  }

  /**
   * Every MCP tool beyond the short list that a chat agent may be offered
   * (#Q4631): on a vendor that handles a long tool list only.
   */
  public get extended(): LoreAiTool[] {
    return this.tables().extended;
  }

  /**
   * The short list, reads then writes: what a small model is offered.
   */
  public get shortList(): LoreAiTool[] {
    return [...this.inProject, ...this.writes];
  }

  /**
   * Every project-scoped tool, the short list then the others: what `$ai`
   * knows, and what an agent may declare.
   */
  public get projectScoped(): LoreAiTool[] {
    return [...this.shortList, ...this.extended];
  }

  /**
   * The tools a vendor is offered from (#Q4631): every one when its models
   * handle a long list (`AiProvider.largeToolsets`), the short list
   * otherwise.
   */
  public candidates(largeToolsets: boolean): LoreAiTool[] {
    return largeToolsets ? this.projectScoped : this.shortList;
  }

  /**
   * Whether a member holding `granted` in the project passes the tool's
   * gates (#Q4631), read from `assistantToolGates.ts`, generated from the
   * code; an `$action` offered as a tool (search, the epic index, the
   * guides) is its own gate.
   *
   * A read needs every gate it runs. A write needs one of its writing
   * gates: a write resolves what it touches through read gates, and runs a
   * second write only for an option it was given (`quest_create` attaching
   * to an epic), so a member who passes none of them could do nothing with
   * it, and one who passes one may. A tool with no gate is gated on sign-in
   * alone. What runs is still decided by the gates themselves.
   */
  public permits(entry: LoreAiTool, granted: Set<string>): boolean {
    const name = this.nameOf(entry);
    const holds = (gate: string[]) => gate.every((it) => granted.has(it));
    const gates = assistantToolGates[name];
    if (gates === undefined) {
      return holds(this.actionPermissions(entry.tool as ActionPrimitive<any>));
    }
    if (gates.length === 0) return true;
    return this.isRead(entry) ? gates.every(holds) : gates.some(holds);
  }

  /**
   * The permissions an `$action`'s own middlewares require.
   */
  protected actionPermissions(action: ActionPrimitive<any>): string[] {
    return (action.middlewares ?? [])
      .flatMap((mw: any) => String(mw?.meta?.permissions ?? "").split(","))
      .map((it: string) => it.trim())
      .filter(Boolean);
  }

  /**
   * Whether a tool only reads: a `$tool` declaring `readOnlyHint`, or a GET
   * `$action`.
   */
  protected isRead(entry: LoreAiTool): boolean {
    const tool = entry.tool as ToolPrimitive<any> & { method?: string };
    if (typeof tool.method === "string") {
      return tool.method === "GET";
    }
    return tool.options.annotations?.readOnlyHint === true;
  }

  /**
   * A project agent's own memory write (#Q4612): known to `$ai`, never in
   * the tables, so `@lore` is never offered it and no agent declares it.
   * `LoreChatResponder` adds it to an agent's run.
   */
  public get memory(): ActionPrimitive<any> {
    return this.alepha.inject(LoreAgentMemoryController).memory_update;
  }

  /**
   * Every tool, in declaration order: what `$ai({ tools })` takes.
   */
  public get tools(): Array<ToolPrimitive<any> | ActionPrimitive<any>> {
    // Every run is in a project since the assistant answers in a chat room
    // (#Q3942): there is no off-project table any more. The memory write
    // last, so the tools before it keep the order the vendor caches.
    return [...this.projectScoped.map((entry) => entry.tool), this.memory];
  }

  /**
   * Whether a call waits for the member's approval (#Q4611): `$ai`'s
   * `confirm`. A write waits only when its entry says `confirm` (a delete,
   * a release's publish, a feedback into another project, a prompt's run,
   * a tool beyond the short list declaring `destructiveHint`, a deploy, a
   * rollback or a workflow run): the others are reversible and stay in the project,
   * and asking twice for what the member's own message asked was a click
   * for nothing. An agent's memory never waits (#Q4612). A read keeps
   * `$ai`'s own rule, and a name the toolset does not know waits.
   */
  public needsConfirmation(tool: { name: string; method: string }): boolean {
    // An agent's own memory (#Q4612): written on its own, by design.
    if (tool.name === this.memory.name) return false;
    const write = this.writes.find((entry) => this.nameOf(entry) === tool.name);
    if (write) return write.confirm === true;
    const read = this.inProject.find(
      (entry) => this.nameOf(entry) === tool.name,
    );
    if (read) {
      if (tool.method === "TOOL") {
        return (
          (read.tool as ToolPrimitive<any>).options.annotations
            ?.readOnlyHint !== true
        );
      }
      return tool.method !== "GET";
    }
    const other = this.extended.find(
      (entry) => this.nameOf(entry) === tool.name,
    );
    return other ? other.confirm === true : true;
  }

  /**
   * What a write that ran wrote, as Lore references it (#Q4611): `#Q12`,
   * `#E3`, `#F7`, `#P4`, for the "done" line beside the answer. Read from
   * the result, then from the call's input. Nothing for a read, a write
   * with no reference (a dashboard card), or a result that does not parse.
   */
  public summarize(call: {
    name: string;
    input: Record<string, unknown>;
    content: string;
  }): string | undefined {
    const prefix = LoreAiToolset.REFERENCES[call.name];
    if (!prefix) return undefined;
    let result: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(call.content);
      if (parsed && typeof parsed === "object") result = parsed;
    } catch {
      // A cut or plain-text result: the input may still name it.
    }
    const key = prefix === "#E" ? "number" : "shortId";
    const value = [result[key], call.input[key]].find(
      (it): it is number =>
        typeof it === "number" && Number.isInteger(it) && it > 0,
    );
    return value === undefined ? undefined : `${prefix}${String(value)}`;
  }

  /**
   * The reference prefix of what each write that runs at once wrote.
   */
  public static readonly REFERENCES: Record<string, string> = {
    quest_create: "#Q",
    quest_comment_add: "#Q",
    quest_update: "#Q",
    quest_complete: "#Q",
    quest_accept: "#Q",
    quest_shelve: "#Q",
    // Beyond the short list (#Q4631), on a large-toolset vendor.
    quest_unshelve: "#Q",
    quest_hold: "#Q",
    quest_unhold: "#Q",
    quest_ready: "#Q",
    quest_draft: "#Q",
    quest_assign: "#Q",
    quest_unassign: "#Q",
    quest_reminder_set: "#Q",
    quest_objective_set: "#Q",
    quest_commit_add: "#Q",
    quest_pull_request_add: "#Q",
    epic_create: "#E",
    epic_update: "#E",
    epic_set_status: "#E",
    epic_shelve: "#E",
    epic_unshelve: "#E",
    epic_pull_request_add: "#E",
    folio_create: "#F",
    folio_update: "#F",
    folio_revert: "#F",
    feedback_accept: "#P",
    feedback_reject: "#P",
    memory_update: "#F",
  };

  /**
   * A tool's name as the model sees it.
   */
  public nameOf(entry: LoreAiTool): string {
    return entry.tool.name;
  }
}

/**
 * One tool of the assistant. What a member must hold to be offered it is
 * its gates (`LoreAiToolset.permits`).
 */
export interface LoreAiTool {
  tool: ToolPrimitive<any> | ActionPrimitive<any>;
  /**
   * A write that waits for the member's approval on its card (#Q4611): a
   * delete, a release's publish, a feedback into another project, a
   * prompt's run, a deploy. Any other write runs at once, and its answer says what
   * it wrote (`LoreAiToolset.summarize`).
   */
  confirm?: true;
}
