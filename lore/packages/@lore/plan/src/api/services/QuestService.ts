import { BotSignatures, ProjectLimits } from "@lore/core/api";
import { type Project, projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository, $sequence } from "alepha/orm";
import { ForbiddenError } from "alepha/server";

import { feedback } from "../entities/feedback.ts";
import { normalizeQuestTags, type Quest, quests } from "../entities/quests.ts";
import { AreaService } from "./AreaService.ts";
import { PlanAudits } from "./PlanAudits.ts";
import { QuestDraftService } from "./QuestDraftService.ts";
import { QuestEventSources } from "./QuestEventSources.ts";

/**
 * Quest rich-text fields (`description`, `completionMessage`) are
 * **Markdown**, not HTML: they are authored by `MarkdownEditor` and rendered
 * by `MarkdownView`, which mounts no `rehype-raw` and leaves react-markdown's
 * default in place — every raw node is escaped to text. That posture is
 * pinned by `MarkdownViewRawHtml.browser.spec.tsx`, whose whole purpose is
 * to turn red if someone reaches for `rehype-raw` later.
 *
 * So there is deliberately **no sanitizer here.** A `sanitizeHtml` helper
 * used to run on `description` and the since-deleted note — a leftover from the TipTap
 * rich-text editor `MarkdownEditor` replaced, allow-listing the tags TipTap
 * emitted. Against Markdown it was not a defence but a corrupter: it deleted
 * any `<word…>` whose name was not allow-listed, code spans and fenced
 * blocks included, silently eating TypeScript generics, JSX snippets and
 * `<placeholder>` text out of quest bodies (quest #1231).
 *
 * Do not reintroduce one. There is no correct storage-level HTML
 * sanitization for a Markdown field: deleting loses content, and escaping to
 * `&lt;` renders literally inside a code span. The renderer is the defence,
 * and `completionMessage` has always been stored unsanitized on exactly that
 * basis. If a surface ever needs to render these as HTML, sanitize *there*.
 */

/**
 * Input for {@link QuestService.createQuest} — the common shape every quest
 * creation path supplies. Optional fields fall back to the same defaults the
 * old inline `quests.create({...})` calls used.
 */
export interface CreateQuestInput {
  projectId: number;
  /**
   * Plain or rich-text title.
   */
  title: string;
  /**
   * Markdown description, stored as authored (see the class doc).
   */
  description: string;
  /**
   * Target area. Created on the project if it does not exist yet.
   */
  area: string;
  priority?: Quest["priority"];
  /**
   * T-shirt size 1 (XS) to 5 (XL); `undefined` falls back to 3 (M).
   */
  size?: number;
  /**
   * Optional glanceable time estimate in minutes; `null`/`undefined` = none.
   */
  estimateMinutes?: number | null;
  /**
   * Optional deadline; `undefined` = none.
   */
  dueAt?: string;
  objectives?: Array<{ id?: number; title: string; completed: boolean }>;
  attachments?: string[];
  tags?: string[];
  dependsOn?: number | null;
  feedbackId?: number;
  /**
   * Born a draft (#E178): not ready to be taken until marked ready. Absent
   * or false, the quest is born `todo`.
   */
  draft?: boolean;
  /**
   * The release this quest ships in. Callers are expected to have run it
   * through `ReleaseAttachmentService` first: this service never validates
   * it, the same way it takes `attachments` as given.
   */
  releaseId?: number;
  /**
   * Provenance marker, e.g. `{ projectErrorId }` for error-forwarded quests.
   */
  source?: Quest["source"];
  /**
   * Id of the user creating the quest.
   */
  createdBy: string;
  /**
   * The quest's project, from a caller whose gate already read it. Without
   * it the create reads it, for the event it records.
   */
  project?: Pick<Project, "id" | "slug" | "title">;
}

/**
 * The single owner of quest-creation mechanics — the `quests.shortId`
 * sequence, the project area-ensure step, and the `quests.create({...})`
 * payload with defaults.
 *
 * Both `QuestController.createQuest` and
 * `ProjectErrorController.forwardProjectErrorToQuest` delegate here so the two paths can
 * never diverge again (the error path historically skipped sanitization,
 * back when there was any).
 * Controllers keep ownership of auth / permission checks; only the creation
 * mechanics live here.
 *
 * Declaring `$repository(quests)` / `$repository(projects)` here also keeps
 * those tables in the ORM/migration graph — same pattern as `SigilService`.
 */
export class QuestService {
  protected readonly audits = $inject(PlanAudits);
  protected readonly questEvents = $inject(QuestEventSources);
  protected readonly signatures = $inject(BotSignatures);

  protected readonly quests = $repository(quests);
  protected readonly feedbackRows = $repository(feedback);
  protected readonly projects = $repository(projects);
  protected readonly areaService = $inject(AreaService);
  protected readonly limits = $inject(ProjectLimits);
  protected readonly drafts = $inject(QuestDraftService);

  /**
   * Per-project sequence for `quests.shortId`. One atomic statement, so two
   * creates never share a number. A create that fails after it outside a
   * transaction leaves a gap, never a duplicate.
   */
  protected readonly questShortId = $sequence();

  /**
   * Give every objective without an `id` the next free one: existing ids are
   * kept, the rest get `max(existing) + 1, +2, ...` (from 0 when none has
   * one). What a write path calls on objectives a caller sent.
   */
  ensureObjectiveIds(
    objectives: Array<
      Omit<Quest["objectives"][number], "id"> & { id?: number }
    >,
  ): Quest["objectives"] {
    const used = new Set<number>();
    for (const o of objectives) if (o.id != null) used.add(o.id);
    let nextFreeId = used.size > 0 ? Math.max(...used) + 1 : 0;
    return objectives.map((obj) => {
      if (obj.id != null) return { ...obj, id: obj.id };
      while (used.has(nextFreeId)) nextFreeId++;
      const id = nextFreeId++;
      used.add(id);
      return { ...obj, id };
    });
  }

  /**
   * Collect quest-attachment file ids embedded in markdown text (the
   * editor emits `![alt](/api/files/<uuid>)`) and merge them into the
   * given attachments list.
   *
   * Runs server-side on every write that carries markdown (description,
   * completion message) so embedded images become quest
   * attachments regardless of the author — web editor or MCP agent
   * (the controller then keeps only ids the author uploaded).
   * Being listed in `quest.attachments` is what lets
   * `LoreFileAccessProvider` resolve the file to a project and grant
   * every member read access; an unmerged embed would 403 for anyone
   * but its uploader.
   */
  mergeEmbeddedAttachments(
    texts: Array<string | undefined>,
    current: string[],
  ): string[] {
    const found = new Set(current);
    const pattern =
      /\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
    for (const text of texts) {
      if (!text) continue;
      for (const match of text.matchAll(pattern)) {
        found.add(match[1]);
      }
    }
    return [...found];
  }

  /**
   * Create a quest. Holds the shared mechanics:
   * 1. allocate the next per-project `shortId`,
   * 2. ensure `area` exists in the `areas` table, persisting it if not,
   * 3. insert the `quests` row with the standard defaults.
   *
   * The caller is responsible for its own auth check before calling this —
   * this service does no permission check of its own. Needs no
   * transaction: a create that fails after the sequence only leaves a gap
   * in the numbers.
   */
  /**
   * Read-only capacity preflight.
   */
  public async assertCapacity(projectId: number): Promise<number> {
    const maxQuestsPerProject = await this.limits.maxQuestsPerProject();
    const questCount = await this.quests.count({
      projectId: { eq: projectId },
    });
    if (questCount >= maxQuestsPerProject) {
      throw new ForbiddenError(
        `This project has reached the maximum number of quests allowed (${maxQuestsPerProject}).`,
      );
    }
    return maxQuestsPerProject;
  }

  async createQuest(input: CreateQuestInput): Promise<Quest> {
    // Before the sequence, so a refused create does not burn a shortId.
    // Here rather than in the controllers because this is the single
    // creation path - the quest form, the MCP tool, the CSV import and
    // error forwarding all land on it, and a cap enforced in only some
    // of them is not a cap.
    await this.assertCapacity(input.projectId);

    const shortId = await this.questShortId.next(String(input.projectId));

    // Only register non-empty areas — an empty `area` is a valid quest
    // field but must not pollute the project's area list.
    //
    // The `areas` table is the sole source of truth for the list.
    //
    // Store what `ensureArea` actually persisted (trimmed), not the raw
    // input — otherwise `area: " foo "` registers the row `foo` while the
    // quest itself points at `" foo "`, matching no row: invisible in the
    // settings list, unselectable in the picker, unfilterable on the board.
    const ensuredArea = await this.areaService.ensureArea(
      input.projectId,
      input.area,
    );

    const fromFeedback = input.feedbackId
      ? await this.feedbackRows.findOne({
          where: { id: { eq: input.feedbackId } },
        })
      : undefined;

    const data = {
      projectId: input.projectId,
      shortId,
      title: input.title,
      description: input.description,
      area: ensuredArea?.name ?? "",
      priority: input.priority ?? "medium",
      // Mirrors the column default rather than relying on it, the same way
      // `priority` above does: a caller that omits the size gets the neutral
      // middle explicitly, not whatever the DDL happens to say.
      size: input.size ?? 3,
      estimateMinutes: input.estimateMinutes ?? undefined,
      dueAt: input.dueAt,
      objectives: this.ensureObjectiveIds(input.objectives ?? []),
      // Taken as given: the controller merges the description's embedded ids
      // and vets the whole list against the author's own uploads first.
      attachments: input.attachments ?? [],
      tags: normalizeQuestTags(input.tags ?? []),
      dependsOn: input.dependsOn ?? undefined,
      feedbackId: input.feedbackId,
      // Born of untrusted feedback, it carries the marker (#Q3987); born of
      // one a member trusted (#Q4216), it is confirmed by that same member
      // and asks for no second confirmation.
      untrusted: fromFeedback?.untrusted ?? false,
      ...(fromFeedback?.untrusted && fromFeedback.trustedAt
        ? {
            untrustedConfirmedAt: fromFeedback.trustedAt,
            untrustedConfirmedBy: fromFeedback.trustedBy ?? undefined,
          }
        : {}),
      releaseId: input.releaseId,
      source: input.source,
      createdBy: input.createdBy,
      createdByBot: await this.signatures.current(),
      history: [],
      ...this.drafts.atCreation(input.draft),
    };
    return this.questEvents.create(data, input.createdBy, input.project);
  }
}
