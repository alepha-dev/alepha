import {
  BotSignatures,
  MAX_REF_NUMBERS,
  parseRefNumbers,
  ResourceLinkService,
  type SignedBotLookup,
} from "@lore/core/api";
import { displayName } from "@lore/core/schemas";
import { $inject, type Infer } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";

import { folioDirectories } from "../entities/folioDirectories.ts";
import type { FolioRevision } from "../entities/folioRevisions.ts";
import { type Folio, folios } from "../entities/folios.ts";
import { knowledgeRelations } from "../relations/knowledgeRelations.ts";
import type { FolioLastWrite } from "../schemas/folioLastWriteSchema.ts";
import type { folioListQuerySchema } from "../schemas/folioListQuerySchema.ts";
import type { FolioRecentEntry } from "../schemas/folioRecentEntrySchema.ts";
import type { FolioTreeEntry } from "../schemas/folioTreeEntrySchema.ts";
import { FolioAttachmentService } from "./FolioAttachmentService.ts";
import {
  type DirectoryMapLoader,
  type DirectoryRow,
  FolioLinkResolver,
} from "./FolioLinkResolver.ts";
import { FolioSearchTerms } from "./FolioSearchTerms.ts";
import { FolioTableService } from "./FolioTableService.ts";

/**
 * A column `FolioReadService.list` may read: {@link FolioReadService.LIST_COLUMNS}
 * and, when asked, `content`.
 */
export type FolioListColumn =
  | (typeof FolioReadService.LIST_COLUMNS)[number]
  | "content";

/**
 * Read queries, tree index, reference lookup, and detail hydration for folios.
 */
export class FolioReadService {
  /**
   * How many numbers one `listFolioRefs` call reads.
   */
  public static readonly MAX_REF_IDS = MAX_REF_NUMBERS;

  /**
   * Revisions read per recent folio asked for: a folio keeps ten.
   */
  public static readonly RECENT_WINDOW = 10;

  /**
   * The columns `list` reads: every one `folioListEntrySchema` answers,
   * `content` aside. Never `searchText`, which no response carries (#Q3712).
   */
  public static readonly LIST_COLUMNS = [
    "id",
    "shortId",
    "createdAt",
    "updatedAt",
    "version",
    "projectId",
    "title",
    "type",
    "protected",
    "pinned",
    "directoryId",
    "summary",
  ] as const;

  protected readonly folios = $repository(folios);
  protected readonly directories = $repository(folioDirectories);
  protected readonly revisions = $repository(
    knowledgeRelations,
    "folioRevisions",
  );
  protected readonly linkService = $inject(ResourceLinkService);
  protected readonly attachmentService = $inject(FolioAttachmentService);
  protected readonly searchTerms = $inject(FolioSearchTerms);
  protected readonly tables = $inject(FolioTableService);
  protected readonly linkResolver = $inject(FolioLinkResolver);
  protected readonly signatures = $inject(BotSignatures);

  public async list(query: Infer<typeof folioListQuerySchema>) {
    const where: Record<string, unknown> = {
      projectId: { eq: query.projectId },
    };
    if (query.q) {
      const text = this.searchTerms.conditions("searchText", query.q);
      if (text.length) where.and = text;
    }
    const orderBy = [
      { column: "pinned" as const, direction: "desc" as const },
      { column: "updatedAt" as const, direction: "desc" as const },
    ];
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    const columns: FolioListColumn[] =
      (query.withContent ?? !!query.q)
        ? [...FolioReadService.LIST_COLUMNS, "content"]
        : [...FolioReadService.LIST_COLUMNS];
    if (query.epicId == null && !query.q) {
      return this.withEpics(
        await this.folios.findMany({
          where,
          columns,
          orderBy,
          limit,
          offset,
        }),
      );
    }
    if (query.epicId == null) {
      const [byText, byRow] = await Promise.all([
        this.folios.findMany({
          where,
          columns,
          orderBy,
          limit: offset + limit,
        }),
        this.tables.searchRows(query.projectId, query.q!, offset + limit),
      ]);
      return this.withRowMatches(byText, byRow, offset, limit, columns);
    }
    const filed = await this.linkService.filedChildren(
      { kind: "epic", id: query.epicId },
      "folio",
    );
    const rows = filed.length
      ? await this.folios.findMany({
          where: { ...where, id: { inArray: filed } },
          columns,
          orderBy,
        })
      : [];
    if (query.q) {
      const inEpic = new Set(filed);
      const byRow = (
        await this.tables.searchRows(query.projectId, query.q, 500)
      ).filter((hit) => inEpic.has(hit.folioId));
      return this.withRowMatches(rows, byRow, offset, limit, columns);
    }
    rows.sort(this.byPinnedThenRecent);
    return this.withEpics(rows.slice(offset, offset + limit));
  }

  public async listFolioRefs(projectId: number, shortIdsRaw: string) {
    const shortIds = parseRefNumbers(shortIdsRaw) ?? [];
    if (shortIds.length === 0) return [];
    const rows = await this.folios.findMany({
      where: {
        projectId: { eq: projectId },
        shortId: { inArray: shortIds },
      },
      columns: ["id", "shortId", "title", "type"],
    });
    const files = await this.attachmentService.filesOf(rows);
    return rows.map((r) => ({
      shortId: r.shortId,
      title: r.title,
      type: r.type,
      file: files.get(r.id),
    }));
  }

  /**
   * Every folio (or the newest `limit`) without its body, and in the same
   * step the bodies of the pinned, unprotected ones.
   */
  public async treeEntries(
    projectId: number,
    limit?: number,
    pinnedContent = true,
  ): Promise<FolioTreeEntry[]> {
    const [rows, pinned] = await Promise.all([
      this.folios.findMany({
        where: { projectId: { eq: projectId } },
        columns: [
          "id",
          "shortId",
          "createdAt",
          "updatedAt",
          "projectId",
          "title",
          "type",
          "protected",
          "pinned",
          "directoryId",
          "summary",
        ],
        orderBy: [
          { column: "pinned", direction: "desc" },
          { column: "updatedAt", direction: "desc" },
        ],
        ...(limit != null ? { limit } : {}),
      }),
      pinnedContent
        ? this.folios.findMany({
            where: {
              projectId: { eq: projectId },
              pinned: { eq: true },
              protected: { eq: false },
            },
            columns: ["id", "content"],
          })
        : [],
    ]);
    const bodies = new Map(pinned.map((row) => [row.id, row.content]));
    const [entries, files] = await Promise.all([
      this.withEpics(rows),
      this.attachmentService.filesOf(rows),
    ]);
    return entries.map((row) => {
      const content = bodies.get(row.id);
      const file = files.get(row.id);
      return {
        ...row,
        ...(content === undefined ? {} : { content }),
        ...(file ? { file } : {}),
      };
    }) as FolioTreeEntry[];
  }

  /**
   * The id of the folio a per-project `shortId` names, or `undefined`.
   * Ungated, so the caller must already have proven membership on `projectId`.
   */
  public async idOfShortId(
    projectId: number,
    shortId: number,
  ): Promise<string | undefined> {
    const [row] = await this.folios.findMany({
      where: { projectId: { eq: projectId }, shortId: { eq: shortId } },
      columns: ["id"],
      limit: 1,
    });
    return row?.id;
  }

  public async getByShortId(
    projectId: number,
    shortId: number,
    query: {
      withLinks?: boolean;
      withPath?: boolean;
      withAttachments?: boolean;
      withEpic?: boolean;
      withLastWrite?: boolean;
    },
    reader?: UserAccountToken,
  ) {
    const found = await this.folios.findOne({
      where: {
        projectId: { eq: projectId },
        shortId: { eq: shortId },
      },
    });
    if (!found) throw new NotFoundError("Folio not found");
    return this.detailOf(found, query, reader);
  }

  /**
   * The folio a gate already read, stamped with its epic and carrying the
   * extras asked for.
   */
  public async detailOf(
    found: Folio,
    query: {
      withLinks?: boolean;
      withPath?: boolean;
      withAttachments?: boolean;
      withEpic?: boolean;
      withLastWrite?: boolean;
    },
    reader?: UserAccountToken,
  ) {
    const loadDirectories = this.directoryMapLoader(found.projectId);
    const isFile = found.type === "file";
    const [[folio, epic], links, path, stored, lastWrite] = await Promise.all([
      this.withEpics([found]).then(
        async ([row]) =>
          [
            row,
            query.withEpic && row.epicId != null
              ? (
                  await this.linkService.describe("epic", row.projectId, [
                    row.epicId,
                  ])
                )[0]
              : undefined,
          ] as const,
      ),
      query.withLinks
        ? this.linkResolver.resolveLinks(
            found.id,
            found.projectId,
            loadDirectories,
          )
        : undefined,
      query.withPath
        ? this.resolveDirectoryPath(found.directoryId, loadDirectories)
        : undefined,
      // A file folio always says which file it is.
      query.withAttachments || isFile
        ? this.attachmentService.listHydratedByFolio(found.id)
        : undefined,
      query.withLastWrite ? this.lastWrite(found, reader) : undefined,
    ]);
    if (
      !query.withLinks &&
      !query.withPath &&
      !query.withAttachments &&
      !query.withLastWrite &&
      !query.withEpic &&
      !isFile
    ) {
      return folio;
    }
    return {
      ...folio,
      metadata: {
        links,
        path,
        attachments: isFile ? undefined : stored,
        file: isFile ? stored?.[0] : undefined,
        lastWrite,
        epic: epic
          ? {
              number: epic.shortId,
              title: epic.title,
              status: String(epic.status),
            }
          : undefined,
      },
    };
  }

  /**
   * The folios changed last, each once, with who changed it.
   *
   * Read from the revisions rather than from `updatedAt`, which a pin or a
   * move bumps too: the writer shown would then not be who did it. The window
   * is wide enough for the folios asked for even when each fills its history.
   *
   * The bots are resolved for `reader` in one go, once the folios are known.
   */
  public async recent(
    projectId: number,
    limit: number,
    reader?: UserAccountToken,
  ): Promise<FolioRecentEntry[]> {
    const revisions = await this.revisions.findMany({
      where: { folio: { projectId: { eq: projectId } } },
      columns: ["id", "folioId", "at", "byUserId", "source", "bot"],
      orderBy: [
        { column: "at", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit: limit * FolioReadService.RECENT_WINDOW,
      include: {
        author: {
          select: ["id", "username", "firstName", "lastName", "email"],
        },
      },
    });
    const latest = new Map<string, (typeof revisions)[number]>();
    for (const revision of revisions) {
      if (latest.size === limit) break;
      if (!latest.has(revision.folioId)) latest.set(revision.folioId, revision);
    }
    const heads = [...latest.values()];
    const botOf = await this.signatures.resolve(
      projectId,
      reader,
      heads.map((it) => it.bot),
    );
    return heads.map((it) => ({
      folioId: it.folioId,
      write: this.writeOf(it, botOf),
    }));
  }

  /**
   * Who changed the folio last, for the page to say so without reading the
   * history.
   */
  public async lastWrite(
    folio: Pick<Folio, "id" | "projectId">,
    reader?: UserAccountToken,
  ): Promise<FolioLastWrite | undefined> {
    const [revision] = await this.revisions.findMany({
      where: { folioId: { eq: folio.id } },
      orderBy: [
        { column: "at", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit: 1,
      include: {
        author: {
          select: ["id", "username", "firstName", "lastName", "email"],
        },
      },
    });
    if (!revision) return undefined;
    return this.writeOf(
      revision,
      await this.signatures.resolve(folio.projectId, reader, [revision.bot]),
    );
  }

  /**
   * A revision as a write: the account, the bot or the agent behind it.
   */
  protected writeOf(
    revision: Pick<FolioRevision, "at" | "byUserId" | "source" | "bot"> & {
      author?: Parameters<typeof displayName>[0] | null;
    },
    botOf: SignedBotLookup,
  ): FolioLastWrite {
    return {
      at: revision.at,
      userId: revision.byUserId ?? undefined,
      name: revision.author ? displayName(revision.author) : undefined,
      source: revision.source ?? undefined,
      bot: botOf(revision.bot),
    };
  }

  public async getLinks(folio: Folio) {
    return this.linkResolver.resolveLinks(
      folio.id,
      folio.projectId,
      this.directoryMapLoader(folio.projectId),
    );
  }

  /**
   * A lazily-resolved `id → directory` map for one project, fetched at most
   * once however many callers ask for it, and never at all if none do.
   */
  public directoryMapLoader(projectId: number): DirectoryMapLoader {
    let pending: Promise<Map<string, DirectoryRow>> | undefined;
    return () => {
      pending ??= this.directories
        .findMany({
          where: { projectId: { eq: projectId } },
          columns: ["id", "shortId", "name", "parentId"],
        })
        .then(
          (rows) => new Map((rows as DirectoryRow[]).map((d) => [d.id, d])),
        );
      return pending;
    };
  }

  /**
   * Walk the folio-directory chain from `directoryId` up to the root.
   */
  public async resolveDirectoryPath(
    directoryId: string | undefined,
    loadDirectories: DirectoryMapLoader,
  ): Promise<{ shortId: number; name: string }[]> {
    if (!directoryId) return [];
    const dirById = await loadDirectories();
    const chain: { shortId: number; name: string }[] = [];
    let cursor: string | undefined = directoryId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const dir = dirById.get(cursor);
      if (!dir) break;
      chain.unshift({ shortId: dir.shortId, name: dir.name });
      cursor = dir.parentId;
    }
    return chain;
  }

  /**
   * Stamp each folio with the epic that files it, read from core's link
   * graph (#Q2626): one bounded read for the whole page.
   */
  public async withEpics<T extends { id: string }>(
    rows: T[],
  ): Promise<Array<T & { epicId: number | undefined }>> {
    const parents =
      rows.length === 0
        ? new Map<string, string>()
        : await this.linkService.filedParents(
            "epic",
            "folio",
            rows.map((row) => row.id),
          );
    return rows.map((row) => {
      const epic = parents.get(row.id);
      return { ...row, epicId: epic === undefined ? undefined : Number(epic) };
    });
  }

  protected readonly byPinnedThenRecent = (
    a: { pinned: boolean; updatedAt: string },
    b: { pinned: boolean; updatedAt: string },
  ) =>
    Number(b.pinned) - Number(a.pinned) ||
    (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0);

  /**
   * Folios found by their own text, merged with tables found by a row: one
   * entry per folio, the row carried as `rowMatch`, pinned first then
   * newest, then paged.
   */
  protected async withRowMatches<
    T extends { id: string; pinned: boolean; updatedAt: string },
  >(
    byText: T[],
    byRow: Array<{ folioId: string; number: number; text: string }>,
    offset: number,
    limit: number,
    columns: FolioListColumn[],
  ) {
    const rowOf = new Map(byRow.map((hit) => [hit.folioId, hit]));
    const known = new Set(byText.map((row) => row.id));
    const missing = byRow
      .map((hit) => hit.folioId)
      .filter((id) => !known.has(id));
    const extra = missing.length
      ? await this.folios.findMany({
          where: { id: { inArray: missing } },
          columns,
        })
      : [];
    const merged = [...byText, ...extra].sort(this.byPinnedThenRecent);
    const page = await this.withEpics(merged.slice(offset, offset + limit));
    return page.map((row) => {
      const hit = rowOf.get(row.id);
      return hit
        ? { ...row, rowMatch: { number: hit.number, text: hit.text } }
        : row;
    });
  }
}
