import { PullRequestStateService } from "@lore/core/api";
import {
  ProjectController,
  ResourceRegistry,
  ResourceLinkService,
} from "@lore/core/api";
import { DiagramCheckService, ProjectTools } from "@lore/core/mcp";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";

import { EpicController } from "../../api/controllers/EpicController.ts";
import { EpicReviewController } from "../../api/controllers/EpicReviewController.ts";
import type { EpicReviewsResult } from "../../api/schemas/epicReviewsResultSchema.ts";
import { EpicReviewService } from "../../api/services/EpicReviewService.ts";
import {
  epicCreateParamsSchema,
  epicCreateResultSchema,
  epicDeleteParamsSchema,
  epicDeleteResultSchema,
  epicGetParamsSchema,
  epicGetResultSchema,
  epicListParamsSchema,
  epicListResultSchema,
  epicPullRequestAddParamsSchema,
  epicPullRequestAddResultSchema,
  epicReviewAnswerParamsSchema,
  epicReviewAnswerToolResultSchema,
  epicReviewCreateParamsSchema,
  epicReviewCreateResultSchema,
  epicSetStatusParamsSchema,
  epicSetStatusResultSchema,
  epicShelveParamsSchema,
  epicShelveResultSchema,
  epicUpdateParamsSchema,
  epicUpdateResultSchema,
} from "../schemas/epicSchemas.ts";
import {
  pullRequestBodyOf,
  pullRequestRefsOf,
} from "../schemas/pullRequestSchemas.ts";

/**
 * MCP tools for epic operations.
 *
 * Modelled closely on `ReleaseTools`, including its `resolveProjectId`
 * helper. One difference: an epic has no id-only lookup on
 * `EpicController`, so — unlike releases (`id` / `number`) and quests
 * (`id` / `shortId`) — every epic reference here is `number` + project.
 */
export class EpicTools {
  protected readonly epicController = $inject(EpicController);
  protected readonly pullRequestStates = $inject(PullRequestStateService);
  protected readonly reviewController = $inject(EpicReviewController);
  protected readonly reviewService = $inject(EpicReviewService);
  protected readonly links = $inject(ResourceLinkService);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly projectController = $inject(ProjectController);
  protected readonly diagrams = $inject(DiagramCheckService);
  protected readonly projectTools = $inject(ProjectTools);

  /**
   * Resolve project ID from params (by ID or name).
   */
  protected async resolveProjectId(
    project?: number,
    projectName?: string,
  ): Promise<number> {
    // One implementation, in `ProjectTools`. See the note there.
    return await this.projectTools.resolveProjectId(project, projectName);
  }

  /**
   * List all epics for a project.
   */
  epic_list = $tool({
    description:
      "List all epics for a project: draft, ready, in progress, completed and shelved alike: nothing is left out here. An epic is a bounded initiative that spans several areas and owns quests and folios. Sorted by epic number ascending. Each entry includes id, number, title, description, status, questCount, and the completed/total progress rollup, counted over EVERY quest in the epic, drafts included.",
    title: "List epics",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: epicListParamsSchema,
      result: epicListResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );

      const result = await this.epicController.getEpics({
        params: { projectId },
      });

      return {
        epics: result.map((epic) => ({
          id: epic.id,
          number: epic.number,
          title: epic.title,
          description: epic.description,
          status: epic.status,
          questCount: epic.questCount,
          progress: epic.progress,
          createdAt: epic.createdAt,
          startedAt: epic.startedAt,
          completedAt: epic.completedAt,
          // The column stores an id; this surface speaks in per-project
          // numbers, the same split `quest_*` makes with `dependsOn_shortId`.
          // `buildEpicResource` is what resolves it.
          dependsOn_number: epic.dependsOnNumber,
          dependsOn_status: epic.dependsOnStatus,
        })),
      };
    },
  });

  /**
   * Get a single epic by its per-project number.
   */
  epic_get = $tool({
    description:
      "Fetch a single epic by its per-project number, including its description, status, progress rollup (completed/total quest counts; every quest in the epic counts, drafts included), the folios filed under it (shortId, title, summary; read a body with `folio_get`), and `review`: the review blockers and questions still open (the owner's to resolve, blockers first) and the decision log, one line per answered blocker or question or standing decision, binding on whoever reviews or works the epic. Use quest_list with the `epic` filter to fetch the quests themselves.",
    title: "Get epic",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: epicGetParamsSchema,
      result: epicGetResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );

      // The epic, its rollup and its filed folios in one action, so the
      // folios are read beside the rollup rather than after it (#Q2636).
      const epic = await this.epicController.getEpicDetailByNumber({
        params: { projectId, number: params.number },
      });
      const folios = epic.folios;

      // GitHub's state beside each record, from Lore's rows (#Q4367).
      const prStates = await this.pullRequestStates
        .statesFor(
          epic.projectId,
          (epic.pullRequests ?? []).map((pr) => pr.url),
        )
        .catch(() => []);
      return {
        id: epic.id,
        number: epic.number,
        title: epic.title,
        description: epic.description,
        status: epic.status,
        projectId: epic.projectId,
        questCount: epic.questCount,
        progress: epic.progress,
        createdAt: epic.createdAt,
        startedAt: epic.startedAt,
        completedAt: epic.completedAt,
        dependsOn_number: epic.dependsOnNumber,
        dependsOn_status: epic.dependsOnStatus,
        folios: folios.map((folio) => ({
          shortId: folio.shortId,
          title: folio.title,
          // Omit when empty so agents seeing the field always trust it.
          summary: folio.summary?.trim() ? folio.summary : undefined,
          updatedAt: folio.updatedAt ?? "",
        })),
        pullRequests: pullRequestRefsOf(epic.pullRequests, prStates),
        // Completed, a pull request still open (#Q4691).
        awaitingMerge: epic.awaitingMerge === true,
        review: this.reviewBlock(epic.reviews),
      };
    },
  });

  /**
   * The `review` block `epic_get` inlines (#E121): open questions in full,
   * the decision log one line each, the oldest past {@link LOG_CAP} behind
   * a count.
   */
  protected reviewBlock(result: EpicReviewsResult) {
    const items = result.reviews
      .flatMap((review) => review.items)
      .sort((a, b) => a.number - b.number);
    const open = items.filter((item) => item.state === "open");
    const log = items
      .filter((item) => this.reviewService.inLog(item))
      .map((item) =>
        item.kind === "question" || item.kind === "blocker"
          ? `${item.number}. ${item.kind}: ${item.title} Answer: ${item.answer ?? ""}`
          : `${item.number}. decision: ${item.title}${item.replaces ? ` (overturns ${item.replaces})` : ""}`,
      );
    const full = (item: (typeof items)[number]) => ({
      number: item.number,
      title: item.title,
      context: item.context || undefined,
      suggestions: item.suggestions,
      recommended: item.recommended,
    });
    const kept = log.slice(-EpicTools.LOG_CAP);
    return {
      // Blockers first (#Q3634): a problem that stops the plan outranks a
      // question about it.
      openBlockers: open.filter((item) => item.kind === "blocker").map(full),
      openQuestions: open.filter((item) => item.kind !== "blocker").map(full),
      log: kept,
      ...(log.length > kept.length
        ? { logOmitted: log.length - kept.length }
        : {}),
    };
  }

  /**
   * How many decision-log lines `epic_get` carries before the oldest go
   * behind a count.
   */
  protected static readonly LOG_CAP = 30;

  /**
   * File a review of an epic's plan, every item at once (#E121).
   */
  epic_review_create = $tool({
    description:
      "File the review of an epic's plan as ONE record: every blocker (a problem that stops the plan as written, which the owner must resolve before it is ready), every question for the owner, every decision you took alone, and every change you made (an edit to the epic description, a quest created or sharpened). Allowed only while the epic is 'draft' or 'ready'. Items are numbered per epic, continuing across reviews (1, 2, 3, then 4 in the next review), and the result gives each item its number: quote those numbers in your reply so the owner can answer 'answer 3: B'. An empty review (no item at all) is valid; never invent an item to look thorough. Read epic_get's `review.log` first: do not ask again what is answered there, and file a decision item when you reverse one.",
    title: "File epic review",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: epicReviewCreateParamsSchema,
      result: epicReviewCreateResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const review = await this.reviewController.createEpicReview({
        params: { id: target.id },
        body: { summary: params.summary, items: params.items },
      });

      return {
        review: review.id,
        items: review.items.map((item) => ({
          number: item.number,
          kind: item.kind,
          title: item.title,
        })),
        ...this.diagrams.warn(
          params.items.map((item) => item.context ?? "").join("\n\n"),
        ),
      };
    },
  });

  /**
   * Record the owner's answer to a review item (#E121).
   */
  epic_review_answer = $tool({
    description:
      "Record the owner's answer to one review item of an epic, by its per-epic number: their own text (`answer`), one of the item's suggestions (`suggestion`, by index from 0), or `waive: true` to set a question or blocker aside. Exactly one of the three. Answering a decision overturns it: a new decision is filed with the answer and the old one leaves the log. A change item takes no answer. Allowed only while the epic is 'draft' or 'ready'. Use it when the owner answers in chat ('answer 3: B'); never answer a question or a blocker on your own judgement.",
    title: "Answer epic review item",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: epicReviewAnswerParamsSchema,
      result: epicReviewAnswerToolResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const result = await this.reviewController.answerEpicReviewItem({
        params: { id: target.id, number: params.item },
        body: {
          answer: params.answer,
          suggestion: params.suggestion,
          waive: params.waive,
        },
      });

      return {
        item: result.item.number,
        outcome: result.outcome,
        answer: result.item.answer,
        ...(result.replacement
          ? { replacement: result.replacement.number }
          : {}),
      };
    },
  });

  /**
   * Turn a per-project epic `number` into the id `epics.dependsOn` stores.
   *
   * Three states, and they are not the same thing: `undefined` means the
   * caller did not mention the field and the column is left alone, `0` means
   * clear it, and anything else is a number to resolve. Same sentinel
   * `quest_update`'s `dependsOn_shortId` uses, and for the same reason: a
   * tool schema has no way to send a null.
   */
  protected async resolveDependsOn(
    projectId: number,
    number?: number,
  ): Promise<number | null | undefined> {
    if (number === undefined) return undefined;
    if (number === 0) return null;

    const predecessor = await this.epicController.getEpicByNumber({
      params: { projectId, number },
    });
    return predecessor.id;
  }

  /**
   * Create a new epic.
   */
  epic_create = $tool({
    description:
      "Create a new epic in the project, in the 'draft' status. The status IS the permission. While 'draft' the epic is being specified: quests are filed into it (quest_create / quest_update's `epic_number`) and each one nobody took is a draft (`status: \"draft\"`), which quest_list's default leaves out (its `epic:` filter or `status: \"draft\"` reads them) and nobody can accept. epic_set_status 'ready' says the spec is done: its drafts all become 'todo' and can be accepted, and the plan can still be edited. The first quest accepted or assigned moves the epic to 'in_progress' by itself and freezes its quest set; the last open quest completed or shelved moves it to 'completed', which is terminal. epic_shelve sets the whole plan aside as 'shelved' (not done) and epic_unshelve brings it back. Anything discovered once it is in progress is an objective on a quest already in the epic, or a new epic with dependsOn_number pointing at this one. Any project member may create one.",
    title: "Create epic",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: epicCreateParamsSchema,
      result: epicCreateResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );

      const epic = await this.epicController.createEpic({
        params: { projectId },
        body: {
          title: params.title,
          description: params.description,
          dependsOn: await this.resolveDependsOn(
            projectId,
            params.dependsOn_number,
          ),
        },
      });

      return {
        id: epic.id,
        number: epic.number,
        title: epic.title,
        status: epic.status,
        createdAt: epic.createdAt,
        ...this.diagrams.warn(params.description),
      };
    },
  });

  /**
   * Update an epic's title or description.
   */
  epic_update = $tool({
    description:
      "Update an epic's title, description or predecessor. Omitted fields stay unchanged. Allowed in every status, 'completed' included: the description is the account of what happened and project memory is meant to be curated. Only the quest set and the status are gated by status (see quest_create, quest_update and epic_set_status).",
    title: "Update epic",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: epicUpdateParamsSchema,
      result: epicUpdateResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const epic = await this.epicController.updateEpic({
        params: { id: target.id },
        body: {
          title: params.title,
          description: params.description,
          dependsOn: await this.resolveDependsOn(
            projectId,
            params.dependsOn_number,
          ),
        },
      });

      return {
        id: epic.id,
        number: epic.number,
        title: epic.title,
        updatedAt: epic.updatedAt,
        ...this.diagrams.warn(params.description),
      };
    },
  });

  /**
   * Record a pull request an epic shipped through (#Q3707).
   */
  epic_pull_request_add = $tool({
    description:
      "Record a pull request against an epic: an epic lands as one pull request, and every quest of the epic with none of its own shows it, so one call covers all of them. Use it when you open the pull request, and pass its number and title too. " +
      "Deduped on the URL, so recording the same pull request twice is a no-op. Allowed in every status, 'completed' included. A list rather than one value: a large epic may be split, or reopened after a revert. For a project connected to GitHub, a pull request naming the quest or epic attaches itself, and epic_get and quest_get return its state (open, draft, merged, closed, checks, review) beside the record.",
    title: "Record a pull request on an epic",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: epicPullRequestAddParamsSchema,
      result: epicPullRequestAddResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const epic = await this.epicController.addEpicPullRequest({
        params: { id: target.id },
        body: pullRequestBodyOf(params),
      });

      return {
        id: epic.id,
        number: epic.number,
        pullRequests: pullRequestRefsOf(epic.pullRequests),
      };
    },
  });

  /**
   * Move an epic between its two hand-set statuses.
   */
  epic_set_status = $tool({
    description:
      "Mark an epic 'ready' (its spec is done) or move it back to 'draft' (still being specified). These are the only two statuses set by hand, and only between each other. 'ready' makes every draft quest of the epic 'todo' (`readyAt` stamped), so they can be accepted and quest_list's default lists them; 'draft' makes every quest of it that nobody took or finished a draft again. The epic decides for all its quests at once: quest_ready and quest_draft are refused on them. Two statuses happen on their own: the first quest accepted or assigned moves a ready epic to 'in_progress' and freezes its quest set, and the last open quest completed or shelved moves it to 'completed', which is terminal. An epic that has started cannot go back to 'ready' or 'draft'. The fifth, 'shelved', is set with epic_shelve and undone with epic_unshelve. Asking for the status the epic already has is a no-op. The result carries `openBlockers` and `openQuestions`, the epic's review blockers and questions still open: they never block the move, and are the owner's to weigh, blockers first. " +
      "Deciding that a spec is done is the owner's call. Do not mark an epic ready just to be allowed to work on it: if a quest refuses because its epic is a draft, say so and stop.",
    title: "Set epic status",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: epicSetStatusParamsSchema,
      result: epicSetStatusResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const epic = await this.epicController.setEpicStatus({
        params: { id: target.id },
        body: { status: params.status },
      });

      return {
        id: epic.id,
        number: epic.number,
        title: epic.title,
        status: epic.status,
        openQuestions: epic.openQuestions ?? 0,
        openBlockers: epic.openBlockers ?? 0,
      };
    },
  });

  /**
   * Shelve an epic and its open quests (#E78, folio #1365).
   */
  epic_shelve = $tool({
    description:
      "Set a whole epic aside: the epic becomes 'shelved' and every open quest in it (to do, in progress, on hold) is unassigned, its hold lifted, and shelved. Completed quests stay completed, and quests already shelved stay as they are. Allowed from 'draft', 'ready' and 'in_progress'; a 'completed' epic is refused. A shelved epic is NOT done: epics that depend on it stay blocked, and nothing in it can be accepted, completed, moved or deleted until epic_unshelve. Use this for a plan that will not be worked now, instead of shelving its quests one by one, which would complete an in-progress epic. Calling it again on a shelved epic finishes a shelve that stopped halfway. Returns how many quests were shelved. " +
      "Shelving a plan is the owner's call: do not shelve an epic to get past a refusal.",
    title: "Shelve epic",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: epicShelveParamsSchema,
      result: epicShelveResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const epic = await this.epicController.shelveEpic({
        params: { id: target.id },
      });
      return {
        id: epic.id,
        number: epic.number,
        title: epic.title,
        status: epic.status,
        movedQuests: epic.movedQuests,
      };
    },
  });

  /**
   * Bring a shelved epic back with exactly the quests its shelve set aside.
   */
  epic_unshelve = $tool({
    description:
      "Bring a shelved epic back with ONLY the quests epic_shelve set aside, as to do and unassigned; a quest that was shelved on its own before stays shelved. The epic returns to 'in_progress' if work on it had started, else to 'draft' (a shelved ready epic comes back a draft too): a plan back from the shelf is reviewed again, then marked ready with epic_set_status before its quests can be accepted. Refused unless the epic is 'shelved'. Returns how many quests were brought back.",
    title: "Unshelve epic",
    annotations: { readOnlyHint: false },
    schema: {
      params: epicShelveParamsSchema,
      result: epicShelveResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const epic = await this.epicController.unshelveEpic({
        params: { id: target.id },
      });
      return {
        id: epic.id,
        number: epic.number,
        title: epic.title,
        status: epic.status,
        movedQuests: epic.movedQuests,
      };
    },
  });

  /**
   * Delete an epic AND its quests, while it is `draft` or `ready` (#Q2666),
   * or `shelved` with no completed quest (#Q3950).
   *
   * The description carries the child semantics in its first sentence on
   * purpose, and it used to promise the opposite (quests DETACHED, never
   * deleted), so a stale reading of it is the expensive mistake. An agent
   * decides whether to call a tool from the tool list alone, and "delete the
   * container" reads as "delete what is in it" unless something says
   * otherwise.
   */
  epic_delete = $tool({
    description:
      "Permanently delete an epic AND every quest filed under it; irreversible. Allowed while the epic is `draft` or `ready`, or `shelved` with no completed quest (how a plan set aside is abandoned for good). An `in_progress` or `completed` epic is refused, and so is a shelved one holding a completed quest, because they hold started or shipped work - use epic_shelve to set an in-progress plan aside instead. Its folios are unfiled and kept, never deleted. Use this to remove a mis-created or abandoned plan; to keep the quests, move them out first with quest_update `epic_number: 0`. Returns how many quests were deleted.",
    title: "Delete epic",
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
    },
    schema: {
      params: epicDeleteParamsSchema,
      result: epicDeleteResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const target = await this.epicController.getEpicByNumber({
        params: { projectId, number: params.number },
      });

      const result = await this.epicController.deleteEpic({
        params: { id: target.id },
      });
      return { ok: result.ok, deletedQuests: result.count ?? 0 };
    },
  });
}
