import { $inject, Alepha, z } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $tool } from "alepha/mcp";
import { currentUserAtom } from "alepha/security";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "alepha/server";

import { ProjectController } from "../../api/controllers/ProjectController.ts";
import { ProjectMergeController } from "../../api/controllers/ProjectMergeController.ts";
import { ProjectReportController } from "../../api/controllers/ProjectReportController.ts";
import type { AssignedWorkItem } from "../../api/schemas/assignedWorkItemSchema.ts";
import type { CapabilityKey } from "../../api/schemas/capabilityKeySchema.ts";
import { projectMergeResultSchema } from "../../api/schemas/projectMergeResultSchema.ts";
import { ProjectSlugService } from "../../api/schemas/ProjectSlugService.ts";
import { LoreViewerAllowlist } from "../../api/security/LoreViewerAllowlist.ts";
import { BotSignatures } from "../../api/services/BotSignatures.ts";
import { JobKeyService } from "../../api/services/JobKeyService.ts";
import { McpProjectScope } from "../../api/services/McpProjectScope.ts";
import { ProjectArchiveGuard } from "../../api/services/ProjectArchiveGuard.ts";
import { ProjectMembershipService } from "../../api/services/ProjectMembershipService.ts";
import { ProjectSecurityService } from "../../api/services/ProjectSecurityService.ts";
import {
  projectActivityParamsSchema,
  projectActivityResultSchema,
  projectContextParamsSchema,
  projectContextResultSchema,
  projectInfoParamsSchema,
  projectInfoResultSchema,
  projectListResultSchema,
  projectMergeParamsSchema,
  projectReportParamsSchema,
  projectReportResultSchema,
} from "../schemas/projectSchemas.ts";
import { ProjectContextRegistry } from "../services/ProjectContextRegistry.ts";

/**
 * MCP tools for project operations.
 */
export class ProjectTools {
  protected readonly projectController = $inject(ProjectController);
  protected readonly membership = $inject(ProjectMembershipService);
  protected readonly projectMerges = $inject(ProjectMergeController);
  protected readonly contextSections = $inject(ProjectContextRegistry);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly slugs = $inject(ProjectSlugService);
  protected readonly ranks = $inject(RankService);
  protected readonly alepha = $inject(Alepha);
  protected readonly mcpScope = $inject(McpProjectScope);
  protected readonly reports = $inject(ProjectReportController);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * Resolve project ID from params (by ID or name).
   *
   * `public` so sibling tool classes can accept the same `project` /
   * `project_name` pair without each re-implementing the lookup — an agent
   * that can name a project for one tool should be able to name it for all
   * of them.
   */
  public async resolveProjectId(
    project?: number,
    projectName?: string,
  ): Promise<number> {
    const id = await this.lookupProjectId(project, projectName);
    this.mcpScope.resolved(id);
    // A write tool on an archived project is refused (#Q4051).
    const guard = this.alepha.inject(ProjectArchiveGuard);
    if (guard.mcpWrite()) {
      const row = await this.projectSecurity.findProjectById(id);
      if (row) guard.assertWritable(row);
    }
    return id;
  }

  /**
   * The project a `feedback_submit` files into (#Q3971): membership checked
   * like {@link resolveProjectId}, but NOT pinned. The one named exception
   * to a pinned run's single project: feedback is the channel open to people
   * outside a project, so a member of another project filing one there from
   * this room is the feature, and the write still waits for their card.
   * Every other tool goes through {@link resolveProjectId}.
   */
  public async resolveFeedbackTarget(
    project?: number,
    projectName?: string,
  ): Promise<number> {
    return await this.lookupProjectId(project, projectName);
  }

  /**
   * The project a pinned run (a chat room's agent) belongs to, or undefined
   * outside one.
   */
  public pinnedProject(): number | undefined {
    return this.mcpScope.pinnedProject();
  }

  protected async lookupProjectId(
    project?: number,
    projectName?: string,
  ): Promise<number> {
    if (project) {
      // A numeric id needs the membership check that authorizes the call, and
      // nothing else. Reading every project the caller belongs to, mapping
      // each one through `projectMapper.toResource`, and then handing back the
      // id we were given was three of `feedback_list`'s five reads - spent
      // before the tool did any of its own work. An MCP call is one operation
      // per HTTP request, so unlike `POST /api/_batch` there is no sibling to
      // amortize that against: it was paid in full on every tool call.
      //
      // `assertMember` is the same gate `$ownsProject` applies on the HTTP
      // side, and it reads the project row through the ORM's keyed cache.
      //
      // ⚠️ The refusal is deliberately re-thrown as `NotFoundError`.
      // `assertMember` answers `ForbiddenError`, which confirms the project
      // EXISTS; this surface has never distinguished "no such project" from
      // "not yours", and `EpicTools.spec.ts` pins that on the most
      // destructive tool here: a 404, never a 403, since a 403 confirms the
      // project exists. Keeping the read cheap must not widen what a
      // non-member can learn, so both refusals collapse into the message
      // this resolver has always returned. Anything else is a real failure
      // and propagates untouched.
      // ⚠️ ranks: imperative. MCP has no middleware chain of its own here,
      // and this resolver deliberately turns the gate's 403 into a 404 - see
      // below. It moves to the ranks module's imperative check.
      const me = this.alepha.store.get(currentUserAtom);
      if (!me) {
        throw new NotFoundError(`Project with ID ${project} not found`);
      }
      try {
        await this.ranks.assert(
          await this.projectSecurity.organizationIdOf(project),
          "project:read",
          me,
        );
      } catch (error) {
        if (error instanceof ForbiddenError || error instanceof NotFoundError) {
          throw new NotFoundError(`Project with ID ${project} not found`);
        }
        throw error;
      }
      return project;
    }

    if (projectName) {
      // A name has to be compared against the titles, so this path still
      // reads the list. It is the rarer of the two: an agent that has called
      // any tool once is holding ids.
      const projects = await this.myProjects();
      const needle = projectName.toLowerCase();
      const found = projects.find((p) => p.title.toLowerCase() === needle);
      if (found) {
        return found.id;
      }

      // The slug is the spelling an agent actually MEETS. It is what the URL
      // shows (`/:projectSlug/quests/12`), what a pasted link carries, and
      // what `SIGIL_KEY` encodes as `sg_<projectSlug>_<secret>`. Titles agree
      // with their slug only when they are one alphanumeric word, so an agent
      // that read `kanban-v2` off any of those and called a tool with it was
      // told the project does not exist - which reads as "you are not a
      // member" rather than "you spelled it the other way".
      //
      // Exact title first, above: a project literally titled `kanban-v2`
      // still wins over one titled `Kanban V2`.
      //
      // ⚠️ Derived from the title, never read off `projects.slug`. The stored
      // slug is disambiguated on collision, so reading it would let this
      // resolver disagree with what the URL says about the same row; deriving
      // gives the resolver one source.
      const bySlug = projects.filter(
        (p) => this.slugs.slugify(p.title) === needle,
      );
      // ⚠️ Ambiguity resolves to NOTHING, not to the first row. Two titles
      // can slugify alike (`Kanban v2` and `Kanban V2`): a tool that silently
      // writes into the wrong project is worse than one that says it cannot
      // tell them apart. The exact-title pass above has the same hazard and
      // is left as it is - this does not widen it.
      if (bySlug.length === 1) {
        return bySlug[0].id;
      }

      // Unchanged, and deliberately the same string for "no such project" and
      // "not yours" - see the id branch above.
      throw new NotFoundError(`Project "${projectName}" not found`);
    }

    throw new BadRequestError(
      "Project is required. Specify project ID or project_name.",
    );
  }

  /**
   * Every project the caller belongs to, unpaged.
   *
   * ⚠️ Never `projectController.getMyProjects()` here: called with no query
   * it answers the first page of `pageQuerySchema`, ten projects, and every
   * project past the tenth vanished from `project_list` and from
   * `project_name` lookups (#Q2689).
   */
  public async myProjects() {
    const me = this.alepha.store.get(currentUserAtom);
    if (!me) {
      throw new UnauthorizedError();
    }
    return this.membership.listProjectsOf(me.id);
  }

  /**
   * List all projects the user has access to.
   */
  project_list = $tool({
    description:
      "List all projects the user has access to (owned + member-of). Use this to find the project id (required by most other tools) and check the title for project_name lookups. Each entry includes id, title and `rank` - the caller's rank in that project, as `{ key, name }`. What that rank actually GRANTS is `permissions` on `project_info` / `project_context`, which answer for one project.",
    title: "List projects",
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
    },
    schema: {
      params: z.object({}),
      result: projectListResultSchema,
    },
    handler: async () => {
      // A session pinned to a project reads that one only: a bot's answer is
      // read by its whole room.
      const pinned = this.pinnedProject();
      const projects = (await this.myProjects()).filter(
        (it) => pinned === undefined || it.id === pinned,
      );
      const me = this.alepha.store.get(currentUserAtom);

      // ⚠️ `isOwner` is gone, and it was wrong twice over. It was derived
      // from `projects.createdBy`, which stopped being an authorization
      // input in epic #E39 and disagrees with the truth the moment a project
      // is transferred - and a boolean told an agent nothing it could act on
      // anyway: it could not know whether `release_create` would work
      // without trying it and reading the 403.
      //
      // The rank rather than the permission set, and that is the whole
      // reason for the two batched reads below instead of one call per
      // project: a set per row would be one definitions read per project.
      // `project_info` and `project_context` carry the set, for the one
      // project they are about.
      const ids = projects.map((it) => it.id);
      const organizationByProject =
        await this.projectSecurity.organizationIdsByProject(ids);
      const organizationIds = [...organizationByProject.values()];
      const [rankOf, ranksByScope] = await Promise.all([
        me
          ? this.projectSecurity.memberRanksOf(organizationIds, me.id)
          : Promise.resolve(new Map<string, string>()),
        this.ranks.ranksOfMany(organizationIds),
      ]);

      return {
        projects: projects.map((p) => {
          const organizationId = organizationByProject.get(p.id);
          const key = organizationId ? rankOf.get(organizationId) : undefined;
          const named = key
            ? ranksByScope.get(organizationId!)?.find((it) => it.key === key)
            : undefined;

          return {
            id: p.id,
            title: p.title,
            ...(key ? { rank: { key, name: named?.name ?? key } } : {}),
            ...(p.archivedAt ? { archivedAt: p.archivedAt } : {}),
          };
        }),
      };
    },
  });

  /**
   * Get project information.
   */
  project_merge = $tool({
    description:
      "OWNER ONLY: needs `project:delete` in BOTH projects. Merge one project into another: every quest, epic, folio, feedback item, release, area, sigil, app and subscription of `source` moves into `target`. A per-project number `target` already uses is renumbered above its counter, and `[[#Q12]]` references and Lore URLs inside moved text follow. A release joins `target`'s release of the same tag, an area its area of the same name. A row whose unique key both projects hold (a sigil name, an app/env pair, a stack) is a CONFLICT: the plan lists it and a real run refuses until it is resolved. **Dry run by default**: read `steps` (and any `conflicts`) before passing `dryRun: false`. `report` is the mapping as markdown, to publish as a folio in `target` with `folio_create`. Archive `source` afterwards; this tool deletes no project.",
    title: "Merge projects",
    annotations: {
      destructiveHint: true,
    },
    schema: {
      params: projectMergeParamsSchema,
      result: projectMergeResultSchema,
    },
    handler: async ({ params }) =>
      this.projectMerges.mergeProject({
        params: { id: params.source },
        body: { target: params.target, dryRun: params.dryRun },
      }),
  });

  /**
   * A member's display name, first and last, when they have one.
   */
  protected memberName(member: {
    firstName?: string | null;
    lastName?: string | null;
  }): string | undefined {
    return (
      [member.firstName, member.lastName].filter(Boolean).join(" ") || undefined
    );
  }

  project_info = $tool({
    description:
      "Get lightweight metadata about a project — areas (each with a `name` and a `description` of what it covers), currently-active quests for the calling user, membership info, and its `members` (each with the `username` handle `quest_assign` takes, name, rank and `assignable`). Call this before `quest_create` and REUSE an existing area's exact name rather than inventing a new one; read each area's `description` to pick the right one. For a richer orientation that also includes the folio index, prefer `project_context`.",
    title: "Project info",
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
    },
    schema: {
      params: projectInfoParamsSchema,
      result: projectInfoResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );

      // The project and the modules' sections in one step (#Q2636): the
      // sections need nothing of the project but the viewer's open work,
      // which they await, and the resolver above already proved membership.
      const project = this.projectController.getProjectById({
        params: { id: projectId },
      });
      const [result, sections, members] = await Promise.all([
        project,
        this.contextSections.info({
          projectId,
          assignedWork: this.questsOf(project),
        }),
        // Who a quest can be assigned to (#E196): the list the assignee
        // picker reads, so the email shows only to a caller with member:read.
        this.projectController.getProjectUsers({
          params: { id: projectId },
          query: { assignable: true, ranks: true },
        }),
      ]);

      return {
        id: result.id,
        title: result.title,
        // Work's, through its registered section; none without it.
        areas: [],
        ...sections,
        createdAt: result.createdAt,
        activeQuests: result.quests.map((quest) => ({
          id: quest.id,
          shortId: quest.shortId,
          title: quest.title,
          area: quest.area,
          priority: quest.priority,
          ...(quest.started == null ? {} : { started: quest.started }),
        })),
        members: members.map((member) => ({
          id: member.id,
          ...(member.username ? { username: member.username } : {}),
          ...(this.memberName(member) ? { name: this.memberName(member) } : {}),
          ...(member.rank ? { rank: member.rank } : {}),
          assignable: !!member.assignable,
          ...(member.email ? { email: member.email } : {}),
        })),
        ...(result.rank ? { rank: result.rank } : {}),
        permissions: result.permissions ?? [],
        readOnly:
          !!result.rank &&
          LoreViewerAllowlist.isReadOnly(result.permissions ?? []),
      };
    },
  });

  /**
   * One-shot orientation tool. Returns the project's metadata and capability
   * set, then only the sections those capabilities own. Designed as the FIRST
   * call any agent makes when picking up a project-scoped task - folios
   * act as the project's memory for Claude (see apps/lore/AGENTS.md).
   *
   * ⚠️ **A disabled capability's sections are ABSENT, never empty.** An agent
   * reading `epics: []` concludes the project tracks epics and has none yet,
   * then files one; reading no `epics` key at all, it does not. That is why
   * every capability-owned key on `projectContextResultSchema` is optional.
   *
   * Measured on a Remember-only project holding five folios: 947 chars
   * (~237 tokens) here against 1216 (~304) with all three capabilities on.
   * The saving is small and the reason to do it is not the saving.
   */
  project_context = $tool({
    description:
      "ORIENTATION TOOL — call FIRST on any project-scoped task. Returns project metadata, your `rank` and `permissions` here, `readOnly` (true when your rank only reads: every write tool is then refused in this project, so do not plan writes), the capability set (what this project DOES: `plan`, `remember`, `ship`, `chat`, each with its options), and then only the sections those capabilities own — a section a project has turned off is ABSENT, never an empty array, because `epics: []` would read as 'no epics yet' rather than 'this project does not track epics'. Plan brings areas (each with a `name` and a `description` of what it covers — read these before filing a quest, and REUSE an existing area's exact name rather than registering a new one), the calling user's currently-active quests, the epic index (number, title, status, questCount; every epic, whatever its status), the folio index (titles + summaries + updatedAt, NO content bodies), AND the full content of any pinned folios (the per-project CLAUDE.md / AGENTS.md — read these first, they're the project rules). An epic's status is the permission on its quests: `draft` is being specified (quests filed, none workable), `ready` is specified (quests to do and workable, plan still editable), `in_progress` began on its own with the first accepted quest (plan frozen), `completed` followed on its own when the last open quest was resolved (terminal), and `shelved` is a plan set aside with epic_shelve (its open quests shelved, not done, dependents still blocked; epic_unshelve brings it back). Only `draft` and `ready` are set with epic_set_status. A draft epic's quests are drafts (`status: \"draft\"`), as is any loose quest marked so: specified, not ready to be taken. `quest_list`'s default leaves drafts out; pass `epic:` or `status: \"draft\"` to read them, and check the epic index (each entry carries `completed` beside `questCount`, so a draft epic with all its quests done reads as what it is) before treating a cluster of related-looking quests as unrelated noise. Work you find and do not intend to take now is filed as a quest to do, tagged `needs-answer` or `needs-human` when it waits on a person, never as a draft. Remember brings the folio index and the pinned folios; folios are this project's shared memory for AI agents — read the index here, then call `folio_get` only on the ones that look relevant. A write into a capability the project does not have is refused with a 400 naming it and how to turn it on. Complete situational awareness in one round-trip, and its size follows the capability set rather than a fixed budget: a Remember-only project with five folios measures ~240 tokens, and ~2K is the ceiling with everything on, almost all of it the pinned-folio bodies. The folio index is capped at 30 entries (sorted by pinned DESC, updatedAt DESC) — when `folios.capped` is true, use `folio_list` with a higher `limit` to fetch the rest. Pinned-folio total content is capped at ~8K chars; when `pinnedFoliosTruncated` is true some pinned bodies were dropped, and a pinned entry carrying `truncatedAt` was cut at that character — `folio_get` either kind by id to read it whole. When `preferredLanguage` is set (ISO 639-1 — e.g. `fr`, `ja`), generated content (quest titles, descriptions, folio bodies) MUST be written in that language unless the user explicitly asks for another.",
    title: "Project context (orientation)",
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
    },
    schema: {
      params: projectContextParamsSchema,
      result: projectContextResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );

      // Reuse `getProjectById` so quest scoping (acceptedBy === user) and
      // membership checks stay in one place.
      const project = this.projectController.getProjectById({
        params: { id: projectId },
      });

      // ⚠️ **What this project has decides what the rest of this call does.**
      // A section a disabled capability owns is OMITTED, never emptied:
      // `epics: []` on a project with no Work reads as "no epics yet", which
      // is a different and wrong answer. It also stops paying for reads whose
      // results the project has no use for.
      //
      // The sections themselves are the modules' (`ProjectContextRegistry`,
      // #E75 #Q2623): Work's areas, active quests, epics and open releases,
      // Knowledge's folio index and pinned folios, merged in their order.
      //
      // They run beside the project read rather than after it (#Q2636). The
      // capability set is the one the resolver's gate already read, memoised
      // for the request, so it costs no trip of its own.
      const [result, sections] = await Promise.all([
        project,
        this.projectSecurity
          .capabilitiesOf(projectId)
          .then((enabled) =>
            this.contextSections.context(
              { projectId, assignedWork: this.questsOf(project) },
              new Set(Object.keys(enabled) as CapabilityKey[]),
            ),
          ),
      ]);
      const capabilities = result.capabilities;

      return {
        id: result.id,
        title: result.title,
        capabilities: capabilities.map((it) => ({
          key: it.key,
          options: it.options,
        })),
        createdAt: result.createdAt,
        ...sections,
        ...(result.rank ? { rank: result.rank } : {}),
        permissions: result.permissions ?? [],
        readOnly:
          !!result.rank &&
          LoreViewerAllowlist.isReadOnly(result.permissions ?? []),
        preferredLanguage: result.preferredLanguage,
      };
    },
  });

  /**
   * One Reports section, aggregated.
   */
  project_report = $tool({
    description:
      "How a project is going, aggregated: the same figures the Reports tabs show, for a period and a section. Read-only. Use it for a status update or a question like 'how did this week go'; `project_context` and the lists give items, not trends. Start with section `overview`, then open the section that explains what moved. Needs the `stats:read` permission.",
    title: "Project report",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: projectReportParamsSchema,
      result: projectReportResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const now = this.dt.now();
      const from = now.subtract(params.days, "day").toISOString();
      const to = now.toISOString();
      const report = await this.reports.getProjectReport({
        params: { id, section: params.section },
        query: { from, to },
      });
      return { section: params.section, from, to, report };
    },
  });

  /**
   * What moved in a project since a timestamp.
   */
  project_activity = $tool({
    description:
      "Everything that happened in a project since a timestamp, in one call: quests filed, accepted, assigned, completed, shelved, edited or deleted, comments posted, epics and releases moved, folios written, feedback triaged. Read-only. " +
      "Call it at the START of a session with the stamp your last session ended on, and again before writing back to a quest you have not re-read: this is what stops you answering a conversation you never saw. " +
      "Events come back oldest first with an `until` cursor to pass as the next call's `since`; events sharing that exact millisecond are not repeated, so treat the cursor as the boundary it is. " +
      "Your own events are excluded unless you pass `includeOwn`; a bot's are not its member's, so each side sees the other's, with the `bot` named beside the `actor`. For the per-quest version of the same signal while scanning a list, `quest_list` rows carry `lastCommentAt`. " +
      "⚠️ This reads a recorded event log, so it reports only what happened AFTER the log existed. Anything older lives on the entities themselves - a quest's own history, a folio's revisions - and is reached with `quest_get` / `folio_history`.",
    title: "Project activity since",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: projectActivityParamsSchema,
      result: projectActivityResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const me = this.alepha.store.get(currentUserAtom);

      const size = params.limit ?? 100;
      const page = await this.projectController.getProjectActivity({
        params: { id: projectId },
        query: {
          // Exclusive, which is what makes `since: previous.until` safe.
          after: params.since,
          size,
          // Oldest first, which is what a cursor pages forward through. The
          // page reads the same endpoint the other way round.
          sort: "createdAt",
        },
      });

      // `after` has already excluded the boundary at the column's precision.
      // This second pass excludes it at the CALLER's precision, which is the
      // millisecond ISO stamp handed out as `until` - the two differ wherever
      // the column stores more than a millisecond. Without it the same event
      // arrives on every call, forever.
      //
      // The cost is the standard one for a timestamp cursor: two events
      // sharing an exposed millisecond with `until` are not reported. Stated
      // in the tool description rather than hidden.
      const rows = page.content.filter((row) => row.createdAt > params.since);
      // Filtered here rather than in the query: `auditQuerySchema` has no
      // "every user but this one" filter, and adding one to the framework to
      // serve a default nobody asked for would be the wrong place to spend it.
      // The cursor below is computed from what was READ, not from what was
      // kept, so an excluded event is never handed out again.
      // "Own" is per bot, never per job (#Q5920): a bot reads what its member
      // and their other bots did, and a member's agent what the bots did.
      const mine = BotSignatures.keyOf(
        await this.alepha.inject(BotSignatures).current(),
      );
      const own =
        params.includeOwn || !me?.id
          ? rows
          : rows.filter(
              (row) =>
                row.userId !== me.id || (row.delegate ?? undefined) !== mine,
            );
      // Under a job key, no event of an item written outside the team that
      // no member trusted, nor of a quest born of one (#Q4287).
      const hidden = await this.alepha
        .inject(JobKeyService)
        .hiddenFor(projectId);
      const kept = hidden
        ? own.filter(
            (row) =>
              !JobKeyService.names(hidden, {
                kind: row.type,
                number: row.resourceId,
              }),
          )
        : own;

      return {
        events: kept.map((row) => ({
          createdAt: row.createdAt,
          type: row.type,
          action: row.action,
          userId: row.userId,
          actor: row.actor,
          bot: row.bot,
          resourceId: row.resourceId,
          description: row.description,
          // ⚠️ Load-bearing since #1872, not decoration. Coalescing means one
          // event here can stand for ten writes, so an agent reading this
          // feed would silently lose that without the count - and `updatedAt`
          // is what tells it the burst ran until 14:52 rather than ending at
          // `createdAt`.
          eventCount: row.eventCount ?? 1,
          updatedAt: row.updatedAt,
          summary: this.activitySummary(row),
        })),
        truncated: rows.length >= size,
        since: params.since,
        // The last event READ. With nothing to report, the window's own start
        // is the honest cursor.
        until: rows.at(-1)?.createdAt ?? params.since,
      };
    },
  });

  /**
   * The viewer's open work off a pending project read, for the context
   * sections. Its rejection is the project read's own, which the caller
   * already awaits; a section that never asks must not leave it unobserved.
   */
  protected questsOf(
    project: Promise<{ quests: AssignedWorkItem[] }>,
  ): Promise<AssignedWorkItem[]> {
    const quests = project.then((it) => it.quests);
    quests.catch(() => undefined);
    return quests;
  }

  /**
   * One readable phrase for an event, so an agent does not have to decode
   * `type` and `action` against each other to know what happened.
   *
   * Deliberately generic rather than a per-pair lookup table: there are eight
   * types and up to fourteen actions each, and a table of a hundred phrases
   * goes stale the first time somebody adds an action without noticing it.
   * `"completed quest #208"` from the two columns is worth more than a
   * hand-written phrase that stops matching.
   */
  protected activitySummary(row: {
    type: string;
    action: string;
    resourceId?: string;
    description?: string;
    eventCount?: number;
  }): string {
    // `#` reads as an identifier for the numbered kinds and as noise for a
    // release, whose id is already a tag like `0.28.0`.
    const numbered = row.type === "quest" || row.type === "epic";
    const ref = row.resourceId
      ? ` ${numbered ? "#" : ""}${row.resourceId}`
      : "";
    const title = row.description ? ` (${row.description})` : "";
    // The count belongs in the phrase, not only in the field: this string is
    // what an agent skims, and "update quest #12" reading the same for one
    // edit and for twelve is the information coalescing would otherwise cost.
    const times = (row.eventCount ?? 1) > 1 ? ` x${row.eventCount}` : "";
    return `${row.action}${times} ${row.type}${ref}${title}`;
  }
}
