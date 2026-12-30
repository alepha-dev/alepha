import {
  ResourceRegistry,
  $ownsProject,
  BestEffort,
  ResourceLinkService,
  auditActor,
  auditScope,
  parseRefNumbers,
} from "@lore/core/api";
import { formatReference, type Project } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, $sequence } from "alepha/orm";
import { OwnedResourceProvider, type UserAccountToken } from "alepha/security";
import {
  $action,
  BadRequestError,
  ForbiddenError,
  okSchema,
} from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { quests } from "../entities/quests.ts";
import { epicDetailSchema } from "../schemas/epicDetailSchema.ts";
import { epicManualStatusSchema } from "../schemas/epicManualStatusSchema.ts";
import { epicRefResourceSchema } from "../schemas/epicRefResourceSchema.ts";
import {
  type EpicResource,
  epicResourceSchema,
} from "../schemas/epicResourceSchema.ts";
import { epicShelveResultSchema } from "../schemas/epicShelveResultSchema.ts";
import {
  type ReleaseCascade,
  releaseCascadeSchema,
} from "../schemas/releaseCascadeSchema.ts";
import { EpicDependencyService } from "../services/EpicDependencyService.ts";
import {
  type EpicProgress,
  EpicProgressService,
} from "../services/EpicProgressService.ts";
import { EpicReviewService } from "../services/EpicReviewService.ts";
import { EpicWorkflowService } from "../services/EpicWorkflowService.ts";
import { PlanAudits } from "../services/PlanAudits.ts";
import { QuestDeletionService } from "../services/QuestDeletionService.ts";
import { QuestDraftService } from "../services/QuestDraftService.ts";
import { QuestLandingService } from "../services/QuestLandingService.ts";
import { QuestShelvingService } from "../services/QuestShelvingService.ts";
import { QuestStatusEvents } from "../services/QuestStatusEvents.ts";
import { ReleaseAttachmentService } from "../services/ReleaseAttachmentService.ts";
import { ReleaseCascadeService } from "../services/ReleaseCascadeService.ts";
import { ReleaseDraftService } from "../services/ReleaseDraftService.ts";
import { WorkEventSources } from "../services/WorkEventSources.ts";

/**
 * CRUD, the status lifecycle, and attach/detach for quests and folios.
 *
 * Same `$secure` permission strings as `ReleaseController`
 * (`quest:read` to read, `quest:create` to mutate, `quest:delete` on
 * `deleteEpic` — matching `ReleaseController.deleteRelease` and
 * `QuestController.deleteQuest`, both of which gate delete on its own
 * permission rather than `quest:create`). Multi-write endpoints keep a safe
 * write order so retries stay idempotent.
 *
 * **Every endpoint here is member-gated, read and write alike** - the
 * `QuestController` / `FolioController` rule, not the
 * `ReleaseController` one it was originally modelled on. An epic groups
 * quests and folios, both of which any member may already create, rename
 * and delete; gating the grouping on ownership meant the header's "Create
 * epic" entry (shown to every member, `ProjectActionsCreateButton`) answered
 * 403, and an epic a member could not mark ready or attach anything to would
 * be inert anyway. `deleteEpic` follows `QuestController.deleteQuest`, which
 * is member-gated for the same reason.
 *
 * Project *configuration* stays owner-only — that split lives in
 * `ProjectController` and `ReleaseController`, not here.
 *
 * **This class is now the sole `$repository(epics)` holder.** It replaces
 * `EpicTableRegistration`, the temporary scaffolding Task 1 left behind
 * purely to keep `epics` in the migration snapshot before a real consumer
 * existed.
 *
 * An epic's own view of itself counts every quest it holds, drafts included:
 * the PROJECT's listing surfaces (quest list, Kanban, Reports denominators)
 * leave drafts out, an epic never does. See `computeProgressOf` below.
 */
export class EpicController {
  protected readonly epics = $repository(epics);
  protected readonly eventSources = $inject(WorkEventSources);
  protected readonly quests = $repository(quests);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly linkService = $inject(ResourceLinkService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly attachment = $inject(ReleaseAttachmentService);
  protected readonly releaseDrafts = $inject(ReleaseDraftService);
  protected readonly cascade = $inject(ReleaseCascadeService);
  protected readonly dependencies = $inject(EpicDependencyService);
  /**
   * The epic phase gate: the quest set can change only while the epic is
   * `draft` or `ready`, and only those two statuses are set by hand. Every
   * refusal and its wording is written on the service, once, beside the two
   * automatic transitions the quest actions trigger.
   */
  protected readonly workflow = $inject(EpicWorkflowService);
  protected readonly landing = $inject(QuestLandingService);
  protected readonly audits = $inject(PlanAudits);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly questDeletion = $inject(QuestDeletionService);
  protected readonly shelving = $inject(QuestShelvingService);
  protected readonly statusEvents = $inject(QuestStatusEvents);
  protected readonly drafts = $inject(QuestDraftService);
  protected readonly reviews = $inject(EpicReviewService);
  protected readonly ranks = $inject(RankService);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * One project-layer audit row for something that happened to an epic.
   *
   * `resourceId` is the epic's per-project **number**, which is what
   * `/:projectSlug/epics/:epicNumber` takes - the same reasoning as
   * `QuestController.logEpic`'s shortId. A row id would name a page that does
   * not exist.
   */
  protected async logEpic(
    action: string,
    epic: Pick<Epic, "number" | "title" | "projectId">,
    user: UserAccountToken | undefined,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.audits.epic.logSuccess(action, {
      ...auditActor(user),
      ...auditScope(epic.projectId),
      resourceType: "epic",
      resourceId: String(epic.number),
      description: epic.title,
      ...(metadata ? { metadata } : {}),
    });
  }
  protected readonly epicProgress = $inject(EpicProgressService);

  /**
   * Member gate on the project the route names directly.
   *
   * Declared above the actions on purpose: `use: [this.ownsProject()]` is a
   * field initializer reading another field, so a gate declared below the
   * first action that uses it is `undefined` at construction time.
   */
  protected ownsProject = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId" });

  /**
   * Member gate on the project the epic named by `params.id` belongs to.
   *
   * The epic itself lands on `this.owned.get<Epic>()`, so a handler that
   * needs the row reads it back rather than issuing the same `getById` the
   * gate just did.
   */
  protected ownsEpic = (requires: string | string[]) =>
    $ownsProject({ requires, repository: () => this.epics, param: "id" });

  /**
   * The same two gates plus the Plan capability, for the writes.
   *
   * Gated on the capability rather than on `plan.epics`, deliberately: the
   * option decides what the sidebar OFFERS, and a saved link keeps resolving
   * either way - the rule `projectKanban` set. Reads stay open, because
   * disabling hides and never deletes.
   */
  protected ownsProjectForWork = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId", capability: "plan" });

  protected ownsEpicForWork = (requires: string | string[]) =>
    $ownsProject({
      requires,
      repository: () => this.epics,
      param: "id",
      capability: "plan",
    });

  /**
   * Per-project sequence for `epics.number`. `$sequence` keys its counter
   * on the PROPERTY NAME — renaming this property restarts every
   * project's counter at 1. A rename needs an `UPDATE alepha_sequences
   * SET name` in the migration, exactly as `chapterNumber` →
   * `releaseNumber` did.
   */
  protected epicNumber = $sequence();

  /**
   * How many characters of a description `getEpics` answers with `brief`.
   * The epic list draws it as one truncated line, so a little more than the
   * widest row shows.
   */
  static readonly BRIEF_DESCRIPTION_LENGTH = 240;

  /**
   * Every epic of the project, with its rollup.
   *
   * `brief` cuts each `description` to its first
   * {@link EpicController.BRIEF_DESCRIPTION_LENGTH} characters, whitespace
   * collapsed, for a list that shows one line of it (#Q3713). On a project
   * of 147 epics the full list was 1 MB, 94% of it descriptions. Off by
   * default, so the MCP tools and the CLI answer what they always did. A
   * page that only names epics reads {@link getEpicRefs} instead.
   */
  getEpics = $action({
    path: "/getEpics/:projectId",
    method: "GET",
    use: [this.ownsProject("epic:read")],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      query: z.object({
        brief: z.boolean().optional(),
      }),
      response: z.array(epicResourceSchema),
    },
    handler: async ({ params, query }) => {
      // One aggregate for the whole page rather than four counts per row.
      // The list used to fan a per-epic rollup out over every epic, which is
      // where `GET /api/getEpics/1` got its 89 D1 round trips. Keyed on the
      // project, so it runs beside the epic read rather than after it
      // (#Q2636).
      // The open review questions too (#E121), keyed on the project for the
      // same reason.
      // And how many times each was reviewed (#Q3311), the same way.
      const [allEpics, progress, open, reviewed] = await Promise.all([
        this.epics.findMany({
          where: {
            projectId: { eq: params.projectId },
          },
          orderBy: [{ column: "number", direction: "asc" }],
        }),
        this.epicProgress.computeProgressOfProject(params.projectId),
        this.reviews.countOpenOfProject(params.projectId),
        this.reviews.countReviewsOfProject(params.projectId),
      ]);

      // The `dependsOn` translation, batched for the same reason: one query
      // for the list rather than one per epic that has a predecessor. Every
      // predecessor is in `allEpics` already (a dependency cannot leave its
      // project), so this reads off the rows in hand.
      const byId = new Map(allEpics.map((epic) => [epic.id, epic]));
      return allEpics.map((epic) => {
        const resource = this.toEpicResource(
          epic,
          progress.get(epic.id) ?? this.zeroProgress(),
          epic.dependsOn != null ? byId.get(epic.dependsOn) : undefined,
          open.get(epic.id) ?? { questions: 0, blockers: 0 },
          reviewed.get(epic.id) ?? 0,
        );
        return query.brief
          ? { ...resource, description: this.briefOf(resource.description) }
          : resource;
      });
    },
  });

  /**
   * The start of a description, as one line: whitespace runs collapse to a
   * space, and a text past {@link EpicController.BRIEF_DESCRIPTION_LENGTH}
   * is cut there with an ellipsis.
   */
  protected briefOf(description: string): string {
    const line = description.replace(/\s+/g, " ").trim();
    const max = EpicController.BRIEF_DESCRIPTION_LENGTH;
    return line.length > max ? `${line.slice(0, max)}…` : line;
  }

  /**
   * Every epic in the project, reduced to the four fields another list needs
   * in order to NAME one, plus its pull requests, which a quest with none of
   * its own shows (#Q3707). Feeds the project route, which turns it into both
   * the sidebar's draft-epic badge and the map the quests table's Epic
   * column resolves against.
   *
   * Deliberately not `getEpics`. `epicResourceSchema` is `epics.schema`
   * extended, so it carries `description` (`size: "rich"`): on this project's
   * own database that list is 28 rows and 222 KB of JSON, 213 KB of it
   * descriptions. Every project navigation would pay it, to render a column
   * that is `defaultHidden` and a badge that is one integer. This projection
   * is the same 28 rows in under 2 KB.
   *
   * One query, and no progress rollup: `computeProgressOf`'s two aggregates
   * are exactly what neither caller reads.
   *
   * ⚠️ The badge this replaces had its own `countPlannedEpics` action, and
   * its reasoning survives the swap: `countOpenQuests` counts through
   * `OpenQuestScope`, which leaves drafts out, so every quest of a draft
   * epic is absent from the Quests badge by design, and with no badge here
   * at all that work had no representation in the sidebar whatsoever. `draft` alone, because the quests of a ready or
   * in-progress epic are already counted next to Quests and badging them
   * would double-report them. The count is now derived client-side from this
   * list, the same way `ProjectEpics` already derives it.
   */
  getEpicRefs = $action({
    path: "/getEpicRefs/:projectId",
    method: "GET",
    description:
      "Every epic of a project, as id, number, title, status and the pull requests recorded on it, sorted by number: the index to find an epic by name or status. Read one with its number for its description and quests.",
    use: [this.ownsProject("epic:read")],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      query: z.object({
        // These epics only (`3,12`), each with its quests done (#Q5992): a
        // row that names an epic shows them, the whole list does not.
        numbers: z.string().optional(),
      }),
      response: z.array(epicRefResourceSchema),
    },
    handler: async ({ params, query }) => {
      const numbers = parseRefNumbers(query.numbers);
      if (numbers?.length === 0) return [];
      const rows = await this.epics.findMany({
        where: {
          projectId: { eq: params.projectId },
          ...(numbers ? { number: { inArray: numbers } } : {}),
        },
        columns: ["id", "number", "title", "status", "pullRequests"],
        orderBy: [{ column: "number", direction: "asc" }],
      });
      if (!numbers) return rows;
      const progress = await this.epicProgress.computeProgressOf(
        rows.map((it) => it.id),
      );
      return rows.map((it) => ({
        ...it,
        progress: {
          completed: progress.get(it.id)?.completed ?? 0,
          total: progress.get(it.id)?.total ?? 0,
        },
      }));
    },
  });

  getEpicByNumber = $action({
    method: "GET",
    // Gated on the PARAM, not on the epic it finds: a foreign project is
    // refused before the epics table is touched, and there is nothing to hop
    // from anyway since the lookup is by (project, number) rather than by id.
    use: [this.ownsProject("epic:read")],
    path: "/projects/:projectId/epics/:number",
    schema: {
      params: z.object({
        projectId: z.integer(),
        number: z.integer(),
      }),
      response: epicResourceSchema,
    },
    handler: async ({ params }) => {
      const epic = await this.epics.getOne({
        where: {
          projectId: { eq: params.projectId },
          number: { eq: params.number },
        },
      });

      return await this.buildEpicResource(epic);
    },
  });

  /**
   * {@link getEpicByNumber} with the folios the epic files, for `epic_get`:
   * the predecessor, the rollup and the filed links in one step after the
   * epic row, then the folios described (#Q2636). The folios are `filed`
   * links in core's graph, described by the `folio` kind Knowledge
   * registers (#E75, #Q2626, #Q2623), never a folio read from here. Pinned
   * first, then most recently updated, at most a hundred, as the Epic
   * detail page lists them.
   */
  getEpicDetailByNumber = $action({
    path: "/getEpicDetailByNumber/:projectId/:number",
    method: "GET",
    use: [this.ownsProject("epic:read")],
    schema: {
      params: z.object({
        projectId: z.integer(),
        number: z.integer(),
      }),
      response: epicDetailSchema,
    },
    handler: async ({ params, user }) => {
      const epic = await this.epics.getOne({
        where: {
          projectId: { eq: params.projectId },
          number: { eq: params.number },
        },
      });

      const [resource, folios, reviews] = await Promise.all([
        this.buildEpicResource(epic),
        this.linkService
          .filedChildren({ kind: "epic", id: epic.id }, "folio")
          .then((filed) =>
            this.resources.describe("folio", params.projectId, filed),
          ),
        this.reviews.resultOf(epic, user),
      ]);

      return {
        ...resource,
        folios: folios
          .sort(
            (a, b) =>
              Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
              (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
          )
          .slice(0, 100)
          .map((folio) => ({
            shortId: folio.shortId,
            title: folio.title,
            summary: folio.summary,
            updatedAt: folio.updatedAt,
            pinned: folio.pinned,
          })),
        reviews,
      };
    },
  });

  createEpic = $action({
    method: "POST",
    path: "/createEpic/:projectId",
    use: [this.ownsProjectForWork("epic:write")],
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        title: z.string().min(3).max(80),
        description: z.string().meta({ size: "rich" }).optional(),
        /**
         * The epic that has to come first. It gates the START: no quest of
         * this epic is accepted while the predecessor is not completed - see
         * the column's own comment. `null` is the same as omitting it.
         */
        dependsOn: z.integer().nullable().optional(),
      }),
      response: epicResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      // No `epicId` yet, so neither a self-reference nor a cycle is possible
      // and only the "same project" half of the check can run.
      const dependsOn = await this.dependencies.resolve(
        params.projectId,
        undefined,
        body.dependsOn ?? null,
      );

      const number = await this.epicNumber.next(String(params.projectId));
      // With `epic.created` (#Q4276).
      const epic = await this.eventSources.createEpic(
        {
          projectId: params.projectId,
          number,
          title: body.title,
          description: body.description ?? "",
          status: "draft",
          ...(dependsOn !== null ? { dependsOn } : {}),
        },
        user.id,
      );
      // A brand-new id has no links to clear, so the delete is skipped.
      // Best effort (#Q2555): the epic exists now, and a 500 here would
      // invite a retry that creates a second one.
      await this.bestEffort.run("createEpic: link sync failed", () =>
        this.syncEpicLinks(epic, { created: true }),
      );
      await this.logEpic("create", epic, user);

      return await this.buildEpicResource(epic);
    },
  });

  updateEpic = $action({
    method: "POST",
    path: "/updateEpic/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        title: z.string().min(3).max(80).optional(),
        description: z.string().meta({ size: "rich" }).optional(),
        /**
         * The release this epic ships in. `null` detaches it.
         *
         * A field on the one write path rather than a separate
         * attach/detach pair: one write path is easier to keep honest than
         * two, and both directions need the same refusal anyway. That one
         * path is also what makes the cascade below reach every caller -
         * the epic page, both tables' row menus, and `release_attach` /
         * `release_detach` over MCP all arrive here.
         */
        releaseId: z.integer().nullable().optional(),
        /**
         * The epic that has to come first. `null` clears it.
         *
         * Writable in every status: it gates the start, which is checked when
         * it happens. Cycles are refused, which is a different question; both
         * are settled on the column, in `epics.ts`.
         */
        dependsOn: z.integer().nullable().optional(),
      }),
      /**
       * The epic, plus what its release did to the epic's quests.
       *
       * `releaseCascade` is present only when a cascade ran, so a rename
       * answers exactly what it answered before. It is on this action's
       * response rather than on `epicResourceSchema` because it describes
       * one call, not the epic: a later `epic_get` has nothing to say about
       * a move that already happened.
       */
      response: epicResourceSchema.extend({
        releaseCascade: releaseCascadeSchema.optional(),
      }),
    },
    handler: async ({ params, body, user }) => {
      const epic = this.owned.get<Epic>();

      const target =
        body.releaseId !== undefined
          ? await this.attachment.resolveTarget(
              epic.projectId,
              epic.releaseId,
              body.releaseId,
            )
          : undefined;
      // A draft release holds only drafts (#Q6382).
      if (target?.draft) {
        await this.releaseDrafts.assertEpicEnters(
          target.draft,
          epic,
          epic.releaseId ?? null,
        );
      }
      const releaseId = target?.releaseId;

      const dependsOn =
        body.dependsOn !== undefined
          ? await this.dependencies.resolve(
              epic.projectId,
              epic.id,
              body.dependsOn,
            )
          : undefined;

      const updated = await this.epics.updateById(params.id, {
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
        ...(releaseId !== undefined ? { releaseId } : {}),
        // `null` rather than `undefined` so the column is actually cleared -
        // an undefined patch value reads as "leave unchanged".
        ...(dependsOn !== undefined ? { dependsOn } : {}),
      });
      // The epic's release is its quests' release (#Q2111). Only when it
      // actually moved: a cascade that ran on every update would read the
      // epic's whole quest set to rename it.
      //
      // AFTER the epic's own write, so a refusal on the epic itself never
      // leaves quests pointing at a release the epic is not in.
      const cascade =
        releaseId !== undefined && releaseId !== (epic.releaseId ?? null)
          ? await this.cascade.toQuests(
              updated,
              // The epic's release BEFORE this write, read off the row the
              // gate loaded: it is what tells a quest that was following
              // this epic apart from one that named a release of its own.
              epic.releaseId ?? null,
              releaseId,
            )
          : undefined;

      await this.syncEpicLinks(updated);
      await this.logEpic("update", updated, user, {
        fields: Object.keys(body),
        ...(cascade ? { cascade } : {}),
      });

      return {
        ...(await this.buildEpicResource(updated)),
        ...(cascade ? { releaseCascade: cascade } : {}),
      };
    },
  });

  /**
   * The only status moves a person makes: `draft` to `ready`, and back.
   *
   * `ready` is the one decision left in the lifecycle ("the spec is done,
   * release it to the backlog"). The other two statuses are facts, written by
   * the quest requests that make them true: the first quest accepted or
   * assigned moves a ready epic to `in_progress`, and the request that
   * resolves the last open quest moves it to `completed`
   * (`EpicWorkflowService.startIfReady` / `completeIfResolved`). So the body
   * offers two values, and an agent reading the tool schema sees that it
   * cannot ask for the others.
   *
   * It replaced epic #31's Begin and Conclude clicks (#Q2223). Neither was a
   * decision in practice: the Work-on-it prompt told the agent to make both,
   * and on 2026-09-10 not one of project 1's 49 epics was `active`.
   *
   * Asking for the status the epic already has is a no-op that writes
   * nothing and logs nothing (`epic_set_status` is declared idempotent).
   *
   * ⚠️ **The epic's status writes its quests' draft** (#Q4373, epic #E178).
   * Marking it ready makes every draft quest of it to do (`draftAt` cleared,
   * `readyAt` stamped), and moving it back to `draft` makes every quest
   * nobody took or finished a draft again, each in one statement through
   * `QuestDraftService`, inside `WorkEventSources.setEpicStatus`, which says
   * in which order and why.
   */
  setEpicStatus = $action({
    method: "POST",
    path: "/setEpicStatus/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        status: epicManualStatusSchema,
      }),
      response: epicResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const epic = this.owned.get<Epic>();

      if (body.status === epic.status) {
        return await this.buildEpicResource(epic);
      }
      this.workflow.assertManualEdge(epic, body.status);
      if (body.status === "ready") {
        await this.releaseDrafts.assertEpicReadiable(epic);
      }

      // `epic.ready` when marked ready (#Q4276).
      const updated = await this.eventSources.setEpicStatus(
        epic,
        body.status,
        user.id,
      );

      await this.logEpic("status", updated, user, {
        from: epic.status,
        to: body.status,
      });

      return await this.buildEpicResource(updated);
    },
  });

  /**
   * Shelve the epic and every open quest in it (#E78, folio #1365).
   *
   * From `draft`, `ready` or `in_progress`; `completed` is refused. The epic
   * is written FIRST (`EpicWorkflowService.shelve`), so shelving its last
   * open quest cannot complete it, then each open quest (`todo`,
   * `in_progress`, `on_hold`) is handed back to `todo` and shelved through
   * `QuestShelvingService`, the path `shelveQuest` takes, marked
   * `shelvedWithEpic`. Completed quests and quests already shelved are left
   * alone. A failure halfway leaves the epic `shelved` with some quests open,
   * and calling this again finishes them: an epic already shelved is a retry,
   * not a refusal.
   *
   * Moving the quests needs `quest:update` beside the gate's `epic:write`.
   * Answers the number of quests shelved, as `movedQuests`.
   */
  shelveEpic = $action({
    method: "POST",
    path: "/shelveEpic/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: epicShelveResultSchema,
    },
    handler: async ({ user }) => {
      const epic = this.owned.get<Epic>();
      const project = this.owned.authority<Project>();
      this.workflow.assertShelvable(epic);

      const open = await this.quests.findMany({
        where: {
          epicId: { eq: epic.id },
          completedAt: { isNull: true },
          shelvedAt: { isNull: true },
        },
      });
      await this.assertMayMoveQuests(epic, project, user, open.length);

      const shelved = await this.workflow.shelve(epic, user);
      // Each quest shelved records its status change (#Q5832).
      await this.statusEvents.trackMany(open, user.id, async () => {
        for (const quest of open) {
          await this.shelving.release(quest, user);
          await this.shelving.shelve(quest, user, { withEpic: true });
        }
      });

      return {
        ...(await this.buildEpicResource(shelved)),
        movedQuests: open.length,
      };
    },
  });

  /**
   * Mark landed (#Q5099, review 27): a member clears `landing` on every
   * landing quest of the epic, which then completes. Its pull request is
   * left alone. Refused to job keys.
   */
  markEpicLanded = $action({
    method: "POST",
    path: "/markEpicLanded/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: epicResourceSchema,
    },
    handler: async ({ params, user }) => {
      const epic = this.owned.get<Epic>();
      await this.landing.markLanded({ epic }, user);
      return await this.buildEpicResource(await this.epics.getById(params.id));
    },
  });

  /**
   * Unshelve the epic and exactly the quests its shelve set aside (#E78).
   *
   * Only from `shelved`. The quests carrying `shelvedWithEpic` come back as
   * `todo`, unassigned (they were handed back before being shelved), and a
   * quest shelved one by one before stays shelved. They are written FIRST and
   * the epic LAST (`EpicWorkflowService.unshelve`), so a failure halfway
   * leaves the epic `shelved` with the rest still marked for a retry. The
   * epic returns to `in_progress` when it had started, `draft` otherwise,
   * and then its to-do quests are drafts again (#Q4373).
   *
   * Answers the number of quests unshelved, as `movedQuests`.
   */
  unshelveEpic = $action({
    method: "POST",
    path: "/unshelveEpic/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: epicShelveResultSchema,
    },
    handler: async ({ user }) => {
      const epic = this.owned.get<Epic>();
      const project = this.owned.authority<Project>();
      this.workflow.assertUnshelvable(epic);

      const marked = await this.quests.findMany({
        where: {
          epicId: { eq: epic.id },
          shelvedAt: { isNotNull: true },
          shelvedWithEpic: { eq: true },
        },
      });
      await this.assertMayMoveQuests(epic, project, user, marked.length);

      // Each quest unshelved records one status change (#Q5832), where it
      // ends: `shelved → draft` back in a draft epic, never a `todo` it
      // only passed through, so the epic's drafting records none itself.
      const restored = await this.statusEvents.trackMany(
        marked,
        user.id,
        async () => {
          for (const quest of marked) {
            await this.shelving.unshelve(quest, user, { withEpic: true });
          }
          return await this.workflow.unshelve(epic, user, { tracked: true });
        },
      );

      return {
        ...(await this.buildEpicResource(restored)),
        movedQuests: marked.length,
      };
    },
  });

  /**
   * Shelving an epic shelves its quests, so it needs what shelving one quest
   * needs. Asked only when there is a quest to move.
   */
  protected async assertMayMoveQuests(
    epic: Pick<Epic, "number">,
    project: Project,
    user: UserAccountToken,
    count: number,
  ): Promise<void> {
    if (count === 0) return;
    if (await this.ranks.can(project.organizationId!, "quest:update", user)) {
      return;
    }
    throw new ForbiddenError(
      `Shelving or unshelving Epic ${formatReference("epic", epic.number)} moves ${count} quests, which needs the right to update quests here.`,
    );
  }

  /**
   * Delete the epic AND its quests (#Q2666), while it is `draft` or
   * `ready`, or `shelved` with no completed quest (#Q3950).
   *
   * It used to delete the epic alone and let `quests.epicId`'s
   * `ON DELETE SET NULL` drop every quest into the backlog as an orphan, so
   * deleting a mis-created plan left its whole quest set to clean up by
   * hand. A started or completed epic is refused
   * (`EpicWorkflowService.assertEpicDeletable`): it holds work, and is
   * shelved instead.
   *
   * - **Each quest goes through `QuestDeletionService`**, the path
   *   `QuestController.deleteQuest` takes (dependents, the registry, links,
   *   audit). Never a hand-written `DELETE` on the rows. Deleting them needs
   *   `quest:delete` as well as the gate's `epic:write`.
   * - **Folios are unfiled, never deleted**: they are knowledge and outlive
   *   plans, and `@lore/plan` does not reach into `@lore/remember`. The
   *   `filed` links go with the epic's outbound links below (#Q2626).
   * - **The epic goes LAST.** A failure halfway leaves the epic in place with
   *   the quests not yet deleted, and a retry finishes the job.
   *
   * `epics` carries `deletedAt` (soft delete), so a plain `deleteById` would
   * only UPDATE the row; `force: true` makes it a real delete, which is what
   * fires `dependsOn`'s `SET NULL` on the epics that came after it.
   *
   * Answers the number of quests deleted, as `count`.
   */
  deleteEpic = $action({
    method: "POST",
    path: "/deleteEpic/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const epic = this.owned.get<Epic>();
      const project = this.owned.authority<Project>();

      const doomed = await this.quests.findMany({
        where: { epicId: { eq: epic.id } },
      });
      this.workflow.assertEpicDeletable(
        epic,
        doomed.filter((quest) => quest.completedAt).length,
      );
      if (
        doomed.length > 0 &&
        !(await this.ranks.can(project.organizationId!, "quest:delete", user))
      ) {
        throw new ForbiddenError(
          `Deleting Epic ${formatReference("epic", epic.number)} deletes its ${doomed.length} quests, which needs the right to delete quests here.`,
        );
      }

      for (const quest of doomed) {
        await this.questDeletion.delete(quest, user);
      }

      // `folio_links.from_id` is not a foreign key, so no FK action reaches
      // the link graph — see `ResourceLinkService.deleteLinksFrom`. Every
      // row from the epic goes: its mentions, and the `filed` rows that held
      // its folios.
      await this.linkService.deleteLinksFrom({ kind: "epic", id: params.id });
      // Its reviews go explicitly (#E121), never by the cascade on
      // `epic_reviews.epicId`, which stays as the project deletion's
      // backstop.
      await this.reviews.deleteOf(epic.id);
      await this.epics.deleteById(params.id, { force: true });
      await this.logEpic("delete", epic, user, {
        deletedQuests: doomed.length,
      });

      return { ok: true, count: doomed.length };
    },
  });

  /**
   * File a quest into this epic.
   *
   * ⚠️ **The single choke point for a quest ENTERING an epic**, which is why
   * the release inheritance below is here and not in three places: the epic
   * page's picker, `QuestController.createQuest` (when given `epicId`,
   * #Q5474), and `quest_update` with `epic_number` all arrive at this action.
   */
  attachQuest = $action({
    method: "POST",
    path: "/attachQuest/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({ questId: z.integer() }),
      /**
       * Present only when the quest inherited the epic's release, and shaped
       * like `updateEpic`'s so one reader serves both.
       */
      response: epicResourceSchema.extend({
        releaseCascade: releaseCascadeSchema.optional(),
      }),
    },
    handler: async ({ body, user }) => {
      const epic = this.owned.get<Epic>();
      const cascade = await this.attach(epic, body.questId, user);
      return {
        ...(await this.buildEpicResource(epic)),
        ...(cascade ? { releaseCascade: cascade } : {}),
      };
    },
  });

  detachQuest = $action({
    method: "POST",
    path: "/detachQuest/:id/:questId",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer(), questId: z.integer() }),
      response: epicResourceSchema,
    },
    handler: async ({ params, user }) => {
      const epic = this.owned.get<Epic>();
      await this.detach(epic, params.questId, user);
      return await this.buildEpicResource(epic);
    },
  });

  /**
   * {@link attachQuest} and {@link detachQuest} for a caller that wants no
   * epic back: the same gate and the same move, without the epic's rollup and
   * review counts (#Q6386). What an update of a quest's own epic calls
   * (`QuestController.updateQuestById`).
   */
  moveQuest = $action({
    method: "POST",
    path: "/moveQuest/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        questId: z.integer(),
        to: z.enum(["in", "out"]),
      }),
      response: okSchema,
    },
    handler: async ({ body, user }) => {
      const epic = this.owned.get<Epic>();
      if (body.to === "in") await this.attach(epic, body.questId, user);
      else await this.detach(epic, body.questId, user);
      return { ok: true };
    },
  });

  /**
   * Put a quest in a gate-loaded epic, and answer what the epic's release did
   * to it. Nothing is written for a quest already in it.
   */
  protected async attach(
    epic: Epic,
    questId: number,
    user: UserAccountToken,
  ): Promise<ReleaseCascade | undefined> {
    // Coherence, not access: `$ownsProject` gated the EPIC, and says
    // nothing about the quest being attached to it.
    const quest = await this.quests.getById(questId);
    if (quest.projectId !== epic.projectId) {
      throw new BadRequestError(
        "Quest belongs to a different project than this epic",
      );
    }
    if (quest.epicId === epic.id) return undefined;

    // The plan freeze (epic #31). A quest enters an epic only while
    // that epic is draft or ready, and a MOVE has to satisfy both
    // ends: the quest cannot be pulled out of a frozen plan any more
    // than pushed into one. The target is checked first, since it is
    // what the caller asked for; the source only when there is one.
    this.workflow.assertPlanEditable(epic, { kind: "add" });
    if (quest.epicId != null) {
      const source = await this.epics.findOne({
        where: { id: { eq: quest.epicId } },
      });
      if (source) {
        this.workflow.assertPlanEditable(source, { kind: "remove", quest });
      }
    }

    // In a draft release after the move, by its own release or by the
    // epic's it inherits, it must be able to be a draft (#Q6382). The
    // release is read only when something keeps the quest out of a draft one.
    if (this.releaseDrafts.keepsOut(quest, epic)) {
      const draftRelease = await this.releaseDrafts.draftReleaseOf(quest, epic);
      if (draftRelease) {
        this.releaseDrafts.assertQuestEnters(draftRelease, quest, epic);
      }
    }

    // The epic owns its quests' draft (#Q4373): into a draft epic the
    // quest becomes a draft, into a ready one a draft becomes to do.
    await this.drafts.attach(
      quest,
      epic,
      this.owned.authority<Project>(),
      user.id,
    );

    // A quest joining an epic that already has a release inherits it
    // (#Q2111). Without this the drift returns the first time somebody
    // adds an eleventh quest, which is how the incident that produced
    // this rule happened in the first place.
    const cascade = await this.cascade.toQuest(epic, quest);

    await this.logEpic("attach", epic, user, {
      quest: quest.shortId,
      ...(cascade ? { cascade } : {}),
    });
    return cascade;
  }

  /**
   * Take a quest out of a gate-loaded epic. Nothing is written for a quest
   * that is not in it.
   */
  protected async detach(
    epic: Epic,
    questId: number,
    user: UserAccountToken,
  ): Promise<void> {
    const quest = await this.quests.getById(questId);
    if (quest.epicId !== epic.id) return;

    // The plan freeze (epic #31): a quest leaves an epic only while the
    // epic is draft or ready. Shelve is the route for one that will
    // not be done, and the message says so.
    this.workflow.assertPlanEditable(epic, { kind: "remove", quest });

    await this.quests.updateById(quest.id, { epicId: null });
    // Leaving a draft epic it stays a draft, now loose, unless it is
    // held (#E178 review, item 21).
    await this.drafts.onDetach(quest, user.id);
    await this.logEpic("detach", epic, user, { quest: quest.shortId });
  }

  attachFolio = $action({
    method: "POST",
    path: "/attachFolio/:id",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({ folioId: z.uuid() }),
      response: epicResourceSchema,
    },
    handler: async ({ body, user }) => {
      const epic = this.owned.get<Epic>();

      // Coherence, not access - see `attachQuest`. Through the `folio` kind
      // Knowledge registers, which describes only a folio of this project:
      // Work reads no folio (#E75).
      const [folio] = await this.resources.describe("folio", epic.projectId, [
        body.folioId,
      ]);
      if (!folio) {
        throw new BadRequestError(
          "Folio belongs to a different project than this epic",
        );
      }

      // Filing is a `filed` link in core's graph, never a column on the
      // folio (#Q2626): a folio does not know which epic files it.
      if (
        await this.linkService.file(
          { kind: "epic", id: epic.id },
          { kind: "folio", id: folio.id },
        )
      ) {
        await this.logEpic("attach", epic, user, { folio: folio.shortId });
      }

      return await this.buildEpicResource(epic);
    },
  });

  detachFolio = $action({
    method: "POST",
    path: "/detachFolio/:id/:folioId",
    use: [this.ownsEpicForWork("epic:write")],
    schema: {
      params: z.object({ id: z.integer(), folioId: z.uuid() }),
      response: epicResourceSchema,
    },
    handler: async ({ params, user }) => {
      const epic = this.owned.get<Epic>();

      if (
        await this.linkService.unfile(
          { kind: "epic", id: epic.id },
          { kind: "folio", id: params.folioId },
        )
      ) {
        const [folio] = await this.resources.describe("folio", epic.projectId, [
          params.folioId,
        ]);
        await this.logEpic("detach", epic, user, {
          folio: folio?.shortId,
        });
      }

      return await this.buildEpicResource(epic);
    },
  });

  /**
   * Re-sync this epic's outbound `[[...]]` links.
   *
   * An epic has one markdown field, so unlike the quest equivalent there
   * is nothing to concatenate — but it is a named method for the same
   * reason: the discriminator and the id shape are decided in one place
   * rather than at each call site.
   */
  protected async syncEpicLinks(
    epic: Epic,
    opts: { created?: boolean } = {},
  ): Promise<void> {
    await this.linkService.syncLinks(
      { kind: "epic", id: epic.id, projectId: epic.projectId },
      epic.description ?? "",
      opts,
    );
  }

  /**
   * Attaches the server-computed rollup to an epic row. Counts EVERY
   * quest belonging to the epic, drafts included: the PROJECT's own
   * listing surfaces leave a draft out, but inside the epic's own view
   * every quest counts. An epic reporting 0/13 is telling the truth, one
   * reporting 0/0 because its own quests are hidden from it is not.
   */
  protected async buildEpicResource(epic: Epic): Promise<EpicResource> {
    // One extra read, and only for an epic that HAS a predecessor. Cheap next
    // to the rollup beside it, and it is what stops every consumer holding
    // the epic list purely to turn an id into a `#7`. `getEpics` resolves the
    // same thing off the rows it already holds, with no query at all.
    //
    // ⚠️ `computeProgressOf`, not `computeProgress`: one grouped aggregate
    // rather than four counts. The batched sibling was written for `getEpics`
    // after the 89-round-trip incident and this path simply never switched,
    // so every create, update and status hop paid four statements for a
    // rollup that costs one (#Q2146). `zeroProgress()` covers the epic with
    // no quests, for which `aggregate()` returns no row at all.
    //
    // The two in one step (#Q2636): neither needs the other.
    const [predecessor, progress, open, reviewCount] = await Promise.all([
      epic.dependsOn != null
        ? this.epics.findOne({ where: { id: { eq: epic.dependsOn } } })
        : undefined,
      this.computeProgressOf([epic.id]),
      this.reviews.countOpen(epic.id),
      this.reviews.countReviews(epic.id),
    ]);

    const resource = this.toEpicResource(
      epic,
      progress.get(epic.id) ?? this.zeroProgress(),
      predecessor,
      open,
      reviewCount,
    );
    return resource;
  }

  /**
   * Assembles the resource once the rollup is in hand, so the single-epic
   * path and the batched list path cannot drift on what a resource is.
   *
   * ⚠️ The predecessor is supplied rather than looked up, for the same
   * reason `progress` is: this method is the one place a resource is built,
   * and the two callers reach both facts differently - one row at a time, or
   * batched over the whole list. A lookup in here would make the batched path
   * N+1 again, and computing it in only one caller would let `epic_list`
   * silently stop carrying a field `epic_get` returns. Its `number` and its
   * `status` ride out together, so neither surface can carry one without the
   * other.
   */
  protected toEpicResource(
    epic: Epic,
    progress: EpicProgress,
    predecessor?: Pick<Epic, "number" | "status">,
    open?: { questions: number; blockers: number },
    reviewCount?: number,
  ): EpicResource {
    return {
      ...epic,
      progress,
      questCount: progress.total,
      dependsOnNumber: predecessor?.number,
      dependsOnStatus: predecessor?.status,
      openQuestions: open?.questions,
      openBlockers: open?.blockers,
      reviewCount,
    };
  }

  /**
   * What an epic with no quests reports. `aggregate()` returns no row at
   * all for an empty group, so the caller supplies the zeros rather than
   * reading them back.
   */
  protected zeroProgress(): EpicProgress {
    return { completed: 0, inProgress: 0, shelved: 0, total: 0 };
  }

  /**
   * The rollup for any set of epics, in ONE query whatever the set holds.
   *
   * ⚠️ **The only way to compute it.** There used to be a four-count sibling
   * for the single-epic path, on the reasoning that four counts is the right
   * shape for one epic; it was written before this one and simply never
   * retired. Four statements is not the right shape for anything when one
   * answers the same question, and having two spellings is how `epic_list`
   * and `epic_get` come to disagree about a rollup. Deleted with #Q2146.
   *
   * The four buckets are disjoint by construction, so a caller can derive
   * the untouched remainder as `total - completed - inProgress - shelved`
   * without a fifth count: `shelvedAt` is only ever set on a quest still in
   * `todo` status (see `quests.shelvedAt`), so it never coexists with
   * `acceptedAt` or `completedAt`, and `inProgress` explicitly excludes both
   * of the others.
   *
   * ⚠️ The implementation moved to `EpicProgressService` when the dashboard's
   * epic card became a fifth reader of it (#Q2106). This delegates rather
   * than reimplementing, for the reason that service's own doc gives: the
   * Epics list, `epic_list`, `project_context`, MCP output and the card must
   * never disagree by one, and a second copy is how they would.
   */
  protected async computeProgressOf(
    epicIds: number[],
  ): Promise<Map<number, EpicProgress>> {
    return this.epicProgress.computeProgressOf(epicIds);
  }
}
