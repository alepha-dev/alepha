import {
  BoundParameters,
  type ExportFile,
  ExportPages,
  type ExportPart,
  type ExportReadRequest,
  ExportSourceRegistry,
  ResourceRegistry,
} from "@lore/core/api";
import { comments, folioLinks } from "@lore/core/schemas";
import { $inject, AlephaError } from "alepha";
import { users } from "alepha/api/users";
import { $repository } from "alepha/orm";

import { epics } from "../entities/epics.ts";
import type { Quest } from "../entities/quests.ts";
import { quests } from "../entities/quests.ts";
import { releases } from "../entities/releases.ts";
import { workRelations } from "../relations/workRelations.ts";
import { EpicCsvFormatter } from "./EpicCsvFormatter.ts";
import { EpicMarkdownWriter } from "./EpicMarkdownWriter.ts";
import { PlanCommentSubjects } from "./PlanCommentSubjects.ts";
import { QuestCsvFormatter } from "./QuestCsvFormatter.ts";
import {
  type QuestExportInput,
  QuestMarkdownWriter,
} from "./QuestMarkdownWriter.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";

/**
 * Plan's kinds of a project export (#E198): `quests` (Markdown or CSV) and
 * `epics`, registered on core's `ExportSourceRegistry`.
 *
 * Every read is paged, so no row cap applies: quests and their comments in
 * pages of {@link PlanExportSources.PAGE}, people and filings in batches
 * under D1's bound-parameter ceiling.
 */
export class PlanExportSources {
  public static readonly PAGE = 500;

  protected readonly registry = $inject(ExportSourceRegistry);
  protected readonly questsWith = $repository(workRelations, "quests");
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly releases = $repository(releases);
  protected readonly comments = $repository(comments);
  protected readonly links = $repository(folioLinks);
  protected readonly users = $repository(users);
  protected readonly bound = $inject(BoundParameters);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly mapper = $inject(QuestResourceMapper);
  protected readonly questWriter = $inject(QuestMarkdownWriter);
  protected readonly epicWriter = $inject(EpicMarkdownWriter);
  protected readonly csv = $inject(QuestCsvFormatter);
  protected readonly epicCsv = $inject(EpicCsvFormatter);

  constructor() {
    this.registry.register({
      kind: "quests",
      capability: "plan",
      permission: "quest:read",
      formats: ["md", "csv"],
      native: "csv",
      read: (request) => this.readQuests(request),
    });
    this.registry.register({
      kind: "epics",
      capability: "plan",
      permission: "epic:read",
      // `csv` alone stays the quests' file: epics write CSV in a `native`
      // export only (#Q4889).
      formats: ["md"],
      native: "csv",
      read: (request) => this.readEpics(request),
    });
  }

  protected async readQuests(request: ExportReadRequest): Promise<ExportPart> {
    if (request.format === "csv") {
      const selected = await this.selectQuests(request);
      // One page of full rows is read, written and dropped at a time, as
      // the Markdown path does, so the file grows without the project
      // being held in memory.
      const batches = this.bound.chunk(selected.map((q) => q.id));
      const encoder = new TextEncoder();
      const stream = () => {
        let next = -1;
        return new ReadableStream<Uint8Array<ArrayBuffer>>({
          pull: async (controller) => {
            if (next === -1) {
              next = 0;
              controller.enqueue(
                encoder.encode(this.csv.header()) as Uint8Array<ArrayBuffer>,
              );
              return;
            }
            if (next >= batches.length) {
              controller.close();
              return;
            }
            const rows = await this.fullRows(batches[next++]);
            controller.enqueue(
              encoder.encode(
                this.csv.rows(
                  rows.map((q) => ({
                    shortId: q.shortId,
                    title: q.title,
                    status: q.completedAt
                      ? q.landingAt
                        ? "landing"
                        : "completed"
                      : q.acceptedAt
                        ? "in_progress"
                        : "todo",
                    priority: q.priority,
                    size: q.size,
                    area: q.area ?? "",
                    kanbanColumn: q.kanbanColumn ?? "",
                    release: q.release?.tag ?? "",
                    createdBy: request.name(q.author),
                    acceptedBy: q.acceptedBy
                      ? request.name(q.acceptedByUser)
                      : "",
                    completedBy: q.completedBy
                      ? request.name(q.completedByUser)
                      : "",
                    createdAt: this.iso(q.createdAt) ?? "",
                    acceptedAt: this.iso(q.acceptedAt) ?? "",
                    completedAt: this.iso(q.completedAt) ?? "",
                    objectives: q.objectives ?? [],
                    description: q.description ?? "",
                  })),
                ),
              ) as Uint8Array<ArrayBuffer>,
            );
          },
        });
      };
      return {
        kind: "quests",
        files: [{ path: "quests.csv", data: stream }],
        count: selected.length,
        attachments: 0,
        leftOut: [],
      };
    }

    const selected = await this.selectQuests(request);

    // Markdown: the quests the filters keep are known from a light read;
    // each page of their bodies, comments and people is read when the
    // archive reaches it (`ExportPages`), so one page is held at a time.
    const pages = new ExportPages<number, QuestExportInput>(
      selected.map((q) => q.id),
      this.bound.limit,
      (batch) => this.questPage(request, batch),
    );
    const files: ExportFile[] = selected.map((q) =>
      this.questWriter.lazyFile(q.shortId, async () => {
        const input = await pages.get(q.id);
        if (!input) {
          throw new AlephaError(`Quest Q${q.shortId} was deleted meanwhile`);
        }
        return input;
      }),
    );

    return {
      kind: "quests",
      files,
      count: files.length,
      attachments: 0,
      leftOut: [],
    };
  }

  /**
   * The project's quests the filters keep, in number order: a light read,
   * a page at a time, of what the filters need and no body.
   */
  protected async selectQuests(request: ExportReadRequest) {
    const { filters } = request;
    const statuses = filters.status ? new Set(filters.status) : undefined;
    const numbers = filters.quests ? new Set(filters.quests) : undefined;
    const kept: Array<{ id: number; shortId: number }> = [];
    for (let offset = 0; ; offset += PlanExportSources.PAGE) {
      request.signal?.throwIfAborted();
      const page = await this.quests.findMany({
        where: {
          projectId: { eq: request.projectId },
          ...(request.epicId !== undefined
            ? { epicId: { eq: request.epicId } }
            : {}),
          ...(filters.area && filters.area.length > 0
            ? { area: { inArray: filters.area } }
            : {}),
          ...(filters.since ? { updatedAt: { gte: filters.since } } : {}),
        },
        orderBy: "shortId",
        limit: PlanExportSources.PAGE,
        offset,
        columns: [
          "id",
          "shortId",
          "acceptedAt",
          "completedAt",
          "landingAt",
          "shelvedAt",
          "heldAt",
          "draftAt",
          "tags",
        ],
      });
      for (const q of page) {
        if (numbers && !numbers.has(q.shortId)) continue;
        if (statuses && !statuses.has(this.mapper.questStatus(q))) continue;
        if (filters.tag && !(q.tags ?? []).includes(filters.tag.toLowerCase()))
          continue;
        kept.push({ id: q.id, shortId: q.shortId });
      }
      if (page.length < PlanExportSources.PAGE) break;
    }
    return kept;
  }

  /**
   * These quests whole, with their release, epic and the three people they
   * name. At most a bound-parameter batch.
   */
  protected async fullRows(ids: number[]) {
    return await this.questsWith.findMany({
      where: { id: { inArray: ids } },
      orderBy: "shortId",
      include: {
        release: { select: ["id", "tag"] },
        epic: { select: ["id", "number"] },
        author: true,
        acceptedByUser: true,
        completedByUser: true,
      },
    });
  }

  /**
   * One page of quests as the Markdown writer takes them: bodies, comments
   * in order, people named as the export may name them.
   */
  protected async questPage(
    request: ExportReadRequest,
    ids: number[],
  ): Promise<Map<number, QuestExportInput>> {
    const [rows, thread] = await Promise.all([
      this.fullRows(ids),
      this.comments.findMany({
        where: {
          projectId: { eq: request.projectId },
          subjectType: { eq: PlanCommentSubjects.QUEST },
          subjectId: { inArray: ids },
        },
        orderBy: [
          { column: "createdAt", direction: "asc" },
          { column: "id", direction: "asc" },
        ],
        columns: ["subjectId", "authorId", "createdAt", "body"],
      }),
    ]);
    const authors = await this.people([
      ...new Set(
        thread.flatMap((comment) =>
          comment.authorId ? [comment.authorId] : [],
        ),
      ),
    ]);

    const out = new Map<number, QuestExportInput>();
    for (const q of rows) {
      out.set(q.id, {
        shortId: q.shortId,
        title: q.title,
        status: this.mapper.questStatus(q),
        priority: q.priority,
        size: q.size,
        area: q.area ?? "",
        tags: q.tags ?? [],
        epic: q.epic?.number,
        release: q.release?.tag ?? undefined,
        createdBy: request.name(q.author),
        acceptedBy: q.acceptedBy ? request.name(q.acceptedByUser) : undefined,
        completedBy: q.completedBy
          ? request.name(q.completedByUser)
          : undefined,
        createdAt: this.iso(q.createdAt) ?? "",
        updatedAt: this.iso(q.updatedAt),
        acceptedAt: this.iso(q.acceptedAt),
        completedAt: this.iso(q.completedAt),
        dueAt: this.iso(q.dueAt),
        description: q.description ?? "",
        objectives: (q.objectives ?? []).map((objective) => ({
          title: objective.title,
          completed: objective.completed,
          waivedReason: objective.waivedReason,
        })),
        completionMessage: q.completionMessage ?? undefined,
        comments: thread
          .filter((comment) => comment.subjectId === q.id)
          .map((comment) => ({
            author: comment.authorId
              ? request.name(authors.get(comment.authorId))
              : "",
            createdAt: this.iso(comment.createdAt) ?? "",
            body: comment.body,
          })),
      });
    }
    return out;
  }

  protected async people(ids: string[]) {
    const rows = await this.bound.collect(ids, (batch) =>
      this.users.findMany({
        where: { id: { inArray: batch } },
        columns: ["id", "email", "username"],
      }),
    );
    return new Map(rows.map((row) => [row.id, row]));
  }

  protected async readEpics(request: ExportReadRequest): Promise<ExportPart> {
    const { filters } = request;
    const rows = await this.epics.findMany({
      where: {
        projectId: { eq: request.projectId },
        ...(request.epicId !== undefined ? { id: { eq: request.epicId } } : {}),
        ...(filters.since ? { updatedAt: { gte: filters.since } } : {}),
      },
      orderBy: "number",
    });
    if (rows.length === 0 && request.format !== "csv") {
      return {
        kind: "epics",
        files: [],
        count: 0,
        attachments: 0,
        leftOut: [],
      };
    }

    const [numbers, tags, held, filed] = await Promise.all([
      this.epics
        .findMany({
          where: { projectId: { eq: request.projectId } },
          columns: ["id", "number"],
        })
        .then((all) => new Map(all.map((epic) => [epic.id, epic.number]))),
      this.releases
        .findMany({
          where: { projectId: { eq: request.projectId } },
          columns: ["id", "tag"],
        })
        .then(
          (all) => new Map(all.map((release) => [release.id, release.tag])),
        ),
      this.questsOfEpics(
        request,
        rows.map((epic) => epic.id),
      ),
      this.foliosOfEpics(
        request.projectId,
        rows.map((epic) => epic.id),
      ),
    ]);

    if (request.format === "csv") {
      // One line per epic, with how many of its quests are done (#Q4889).
      // Epics are few: the file is written whole.
      const text = this.epicCsv.format(
        rows.map((epic) => {
          const quests = held.get(epic.id) ?? [];
          return {
            number: epic.number,
            title: epic.title,
            status: epic.status,
            release:
              epic.releaseId != null ? (tags.get(epic.releaseId) ?? "") : "",
            dependsOn:
              epic.dependsOn != null
                ? String(numbers.get(epic.dependsOn) ?? "")
                : "",
            quests: quests.length,
            questsCompleted: quests.filter((q) => q.status === "completed")
              .length,
            createdAt: this.iso(epic.createdAt) ?? "",
            updatedAt: this.iso(epic.updatedAt) ?? "",
            startedAt: this.iso(epic.startedAt) ?? "",
            completedAt: this.iso(epic.completedAt) ?? "",
            description: epic.description ?? "",
          };
        }),
      );
      const bytes = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
      return {
        kind: "epics",
        files: [{ path: "epics.csv", data: () => bytes }],
        count: rows.length,
        attachments: 0,
        leftOut: [],
      };
    }

    const files = rows.map((epic) =>
      this.epicWriter.file({
        number: epic.number,
        title: epic.title,
        status: epic.status,
        dependsOn:
          epic.dependsOn != null ? numbers.get(epic.dependsOn) : undefined,
        release:
          epic.releaseId != null
            ? (tags.get(epic.releaseId) ?? undefined)
            : undefined,
        createdAt: this.iso(epic.createdAt) ?? "",
        updatedAt: this.iso(epic.updatedAt),
        startedAt: this.iso(epic.startedAt),
        completedAt: this.iso(epic.completedAt),
        description: epic.description ?? "",
        quests: held.get(epic.id) ?? [],
        folios: filed.get(epic.id) ?? [],
      }),
    );
    return {
      kind: "epics",
      files,
      count: files.length,
      attachments: 0,
      leftOut: [],
    };
  }

  /**
   * Each epic's quests, by number, read a page at a time.
   */
  protected async questsOfEpics(request: ExportReadRequest, ids: number[]) {
    const wanted = new Set(ids);
    const out = new Map<
      number,
      Array<{ shortId: number; title: string; status: string }>
    >();
    for (let offset = 0; ; offset += PlanExportSources.PAGE) {
      const page: Quest[] = await this.quests.findMany({
        where: {
          projectId: { eq: request.projectId },
          ...(request.epicId !== undefined
            ? { epicId: { eq: request.epicId } }
            : {}),
        },
        orderBy: "shortId",
        limit: PlanExportSources.PAGE,
        offset,
      });
      for (const q of page) {
        if (q.epicId == null || !wanted.has(q.epicId)) continue;
        const list = out.get(q.epicId) ?? [];
        list.push({
          shortId: q.shortId,
          title: q.title,
          status: this.mapper.questStatus(q),
        });
        out.set(q.epicId, list);
      }
      if (page.length < PlanExportSources.PAGE) break;
    }
    return out;
  }

  /**
   * Each epic's filed folios, described by the kind Remember registers:
   * Plan never reads a folio itself.
   */
  protected async foliosOfEpics(projectId: number, ids: number[]) {
    const links = await this.bound.collect(
      ids.map((id) => String(id)),
      (batch) =>
        this.links.findMany({
          where: {
            fromType: { eq: "epic" },
            fromId: { inArray: batch },
            targetType: { eq: "folio" },
            relation: { eq: "filed" },
          },
          columns: ["fromId", "toId"],
        }),
    );
    const out = new Map<number, Array<{ shortId: number; title: string }>>();
    if (links.length === 0) return out;
    const described = await this.resources.describe(
      "folio",
      projectId,
      links.map((link) => link.toId),
    );
    const byId = new Map(described.map((ref) => [ref.id, ref]));
    for (const link of links) {
      const ref = byId.get(link.toId);
      if (!ref) continue;
      const epicId = Number(link.fromId);
      const list = out.get(epicId) ?? [];
      list.push({ shortId: ref.shortId, title: ref.title });
      out.set(epicId, list);
    }
    for (const list of out.values()) list.sort((a, b) => a.shortId - b.shortId);
    return out;
  }

  protected iso(value?: string | Date | null): string | undefined {
    if (value == null) return undefined;
    return new Date(value).toISOString();
  }
}
