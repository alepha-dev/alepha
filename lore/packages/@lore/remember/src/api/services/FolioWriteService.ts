import { BestEffort, ResourceLinkService, auditResource } from "@lore/core/api";
import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, $sequence, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError } from "alepha/server";

import { folioDirectories } from "../entities/folioDirectories.ts";
import {
  type Folio,
  buildFolioSearchText,
  folios,
} from "../entities/folios.ts";
import type { FolioColumnInputOptions } from "../schemas/folioColumnInputOptionsSchema.ts";
import type { FolioColumnType } from "../schemas/folioColumnTypeSchema.ts";
import { isRowsFolio } from "../schemas/folioTypeSchema.ts";
import { FolioAttachmentService } from "./FolioAttachmentService.ts";
import { FolioDirectoryService } from "./FolioDirectoryService.ts";
import {
  FolioHistoryService,
  type RevisionPlan,
} from "./FolioHistoryService.ts";
import { FolioLive } from "./FolioLive.ts";
import { FolioNameService } from "./FolioNameService.ts";
import { FolioReadService } from "./FolioReadService.ts";
import { FolioTableService } from "./FolioTableService.ts";
import { RememberAudits } from "./RememberAudits.ts";

export interface CreateFolioInput {
  title: string;
  content?: string;
  summary?: string;
  projectId: number;
  directoryId?: string | null;
  protected?: boolean;
  pinned?: boolean;
  type?: Folio["type"];
  columns?: Array<{
    name: string;
    type: FolioColumnType;
    options?: FolioColumnInputOptions;
  }>;
  copyTableFrom?: string;
  fileId?: string;
  fileName?: string;
}

export interface UpdateFolioInput {
  title?: string;
  content?: string;
  expectedVersion?: number;
  summary?: string;
  directoryId?: string | null;
  protected?: boolean;
  pinned?: boolean;
}

export interface MoveFolioItemsInput {
  projectId: number;
  folioIds: string[];
  directoryIds: string[];
  parentId: string | null;
}

/**
 * Folio creation, updates, bulk moves, name reservation, and audit logging.
 */
export class FolioWriteService {
  protected readonly database = $inject(DatabaseProvider);
  protected readonly folios = $repository(folios);
  protected readonly directories = $repository(folioDirectories);
  protected readonly linkService = $inject(ResourceLinkService);
  protected readonly directoryService = $inject(FolioDirectoryService);
  protected readonly historyService = $inject(FolioHistoryService);
  protected readonly nameService = $inject(FolioNameService);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly tables = $inject(FolioTableService);
  protected readonly audits = $inject(RememberAudits);
  protected readonly readService = $inject(FolioReadService);
  protected readonly live = $inject(FolioLive);
  protected readonly attachments = $inject(FolioAttachmentService);

  /**
   * Per-project sequence for `folios.shortId`. Must keep exact sequence
   * property name `folioShortId` so `alepha_sequences.name` stays stable.
   */
  protected folioShortId = $sequence();

  /**
   * One project-layer audit row for something that happened to a folio.
   * Never records content.
   */
  public async logFolio(
    action: string,
    folio: { shortId: number; title: string; projectId: number },
    user: UserAccountToken | undefined,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.audits.folio.logSuccess(
      action,
      auditResource("folio", folio, user, metadata),
    );
  }

  /**
   * Resolve a `directoryId` body input. Verifies the directory exists in the
   * same project and returns the canonical UUID.
   */
  public async resolveDirectoryId(
    directoryId: string | null | undefined,
    projectId: number,
  ): Promise<string | undefined> {
    if (directoryId === null || directoryId === undefined) return undefined;
    const directory = await this.directories.findOne({
      where: {
        id: { eq: directoryId },
        projectId: { eq: projectId },
      },
    });
    if (!directory) {
      throw new BadRequestError("Directory not found in this project");
    }
    return directory.id;
  }

  /**
   * Keep a folio's `folio_names` reservation in step with its title and its
   * folder, and return the title it actually got.
   */
  public async reserveTitle(
    id: string,
    existing: { projectId: number; title: string; directoryId?: string },
    desiredTitle: string,
    directoryId: string | null | undefined,
  ): Promise<string> {
    const nextDirectoryId = directoryId ?? undefined;
    if (
      desiredTitle === existing.title &&
      nextDirectoryId === existing.directoryId
    ) {
      return existing.title;
    }
    const scope = this.nameService.scopeOf(existing.projectId, nextDirectoryId);
    return await this.nameService.rename(id, "folio", desiredTitle, scope);
  }

  /**
   * A folio as a link SOURCE.
   */
  public folioSource(folio: { id: string; projectId: number }) {
    return { kind: "folio" as const, id: folio.id, projectId: folio.projectId };
  }

  public async create(body: CreateFolioInput, user: UserAccountToken) {
    const summary = (body.summary ?? "").trim();
    const type = body.type ?? "text";
    const isTable = isRowsFolio(type);
    if (isTable && body.content) {
      throw new BadRequestError(
        "A table folio has no Markdown content: create it with columns, then add rows.",
      );
    }
    if (isTable && (body.protected === true || body.pinned === true)) {
      throw new BadRequestError(
        "A table folio cannot be encrypted or pinned to context yet.",
      );
    }
    if (!isTable && (body.columns || body.copyTableFrom)) {
      throw new BadRequestError(
        'Columns belong to a table or a calendar folio: pass `type: "table"` or `type: "calendar"`.',
      );
    }
    if ((type === "file") !== (body.fileId !== undefined)) {
      throw new BadRequestError(
        'A file folio is created from an uploaded file: pass `type: "file"` and `fileId` together.',
      );
    }
    if (type === "file") {
      if (body.content || body.protected === true || body.pinned === true) {
        throw new BadRequestError(
          "A file folio has no text: it cannot take content, be encrypted or be pinned to context.",
        );
      }
      await this.attachments.assertUploaded(body.fileId!, user.id);
    }
    const source = body.copyTableFrom
      ? await this.folios.findOne({
          where: {
            id: { eq: body.copyTableFrom },
            projectId: { eq: body.projectId },
          },
        })
      : undefined;
    if (body.copyTableFrom && (!source || !isRowsFolio(source.type))) {
      throw new BadRequestError(
        "`copyTableFrom` names no table or calendar folio of this project.",
      );
    }
    const content = type !== "text" ? "" : (body.content ?? "");
    const isProtected = body.protected === true;
    const pinned = body.pinned === true;
    const directoryId = await this.resolveDirectoryId(
      body.directoryId,
      body.projectId,
    );
    const scope = this.nameService.scopeOf(body.projectId, directoryId);
    const id = this.crypto.randomUUIDv7(this.dateTime.nowMillis());
    const created = await this.database.transactional(async () => {
      const title = await this.nameService.claim(
        body.title,
        "folio",
        id,
        scope,
      );
      const shortId = await this.folioShortId.next(String(body.projectId));
      const folio = await this.folios.create({
        id,
        projectId: body.projectId,
        shortId,
        title,
        type,
        content,
        summary,
        directoryId,
        protected: isProtected,
        pinned,
        searchText: isProtected
          ? ""
          : buildFolioSearchText({
              title,
              summary,
              content,
            }),
      });
      if (body.fileId) {
        await this.attachments.place({
          projectId: folio.projectId,
          folioId: folio.id,
          name: (body.fileName ?? body.title).trim(),
          fileId: body.fileId,
        });
      }
      if (isTable) {
        if (source) {
          await this.tables.copyTable(source.id, folio.id, folio.projectId);
        } else {
          await this.tables.seedColumns(folio, body.columns ?? []);
        }
      }
      return folio;
    });
    await this.database.afterCommit(async () => {
      const [readers] = await Promise.all([
        this.live.readersOf(created.projectId),
        isProtected
          ? undefined
          : this.bestEffort.run("createFolio: link sync failed", () =>
              this.linkService.syncLinks(this.folioSource(created), content, {
                created: true,
              }),
            ),
        this.bestEffort.run("createFolio: create revision failed", () =>
          this.historyService.recordRevision(created, user.id, {
            action: "create",
            first: true,
          }),
        ),
        this.logFolio("create", created, user, { protected: isProtected }),
      ]);
      await this.live.changed(
        {
          projectId: created.projectId,
          folioId: created.id,
          updatedAt: created.updatedAt,
          tree: true,
        },
        readers,
      );
    });

    return { ...created, epicId: undefined, revisionsChanged: true };
  }

  public async update(
    existing: Folio,
    body: UpdateFolioInput,
    user: UserAccountToken,
  ) {
    if (
      existing.type === "file" &&
      (body.content || body.pinned === true || body.protected === true)
    ) {
      throw new BadRequestError(
        "This folio is a file: it has no text to edit, pin or encrypt. Its title, summary and directory can change.",
      );
    }
    if (
      existing.type !== "text" &&
      body.content !== undefined &&
      body.content !== ""
    ) {
      throw new BadRequestError(
        "This folio is a table: it has no Markdown content. Change its rows with folio_row_add / folio_row_update / folio_row_delete and its columns with folio_column_set (lore folio row / lore folio column set).",
      );
    }
    if (existing.type !== "text" && body.pinned === true) {
      throw new BadRequestError(
        "A table folio cannot be pinned to context yet: pinning puts a folio's text in every agent's context, and a table's rows are not text.",
      );
    }
    if (existing.type !== "text" && body.protected === true) {
      throw new BadRequestError(
        "A table folio cannot be encrypted: its rows are searched and filtered on the server, which a passphrase only you hold cannot allow.",
      );
    }
    if (
      body.expectedVersion !== undefined &&
      body.expectedVersion !== existing.version
    )
      throw new ConflictError("Folio version changed; re-read before writing");

    if (
      existing.protected &&
      body.content !== undefined &&
      body.protected === undefined
    ) {
      throw new BadRequestError(
        "This folio is protected. Updating its content requires explicitly asserting `protected` (true to re-encrypt, false to remove protection) — omitting it is refused to avoid silently overwriting the encrypted content with plaintext.",
      );
    }

    if (
      body.protected !== undefined &&
      body.protected !== existing.protected &&
      body.content === undefined
    ) {
      throw new BadRequestError(
        `Changing \`protected\` requires sending \`content\` in the matching form: the encrypted envelope when turning protection on, plaintext markdown when turning it off. Received \`protected: ${body.protected}\` with no content, which would leave the folio holding ${existing.protected ? "an unreadable envelope" : "readable plaintext"}.`,
      );
    }

    const desiredTitle = body.title ?? existing.title;
    const content = body.content ?? existing.content;
    const summary =
      body.summary !== undefined ? body.summary.trim() : existing.summary;

    let directoryId: string | null | undefined = existing.directoryId;
    if (body.directoryId !== undefined) {
      if (body.directoryId === null) {
        directoryId = null;
      } else {
        directoryId = await this.resolveDirectoryId(
          body.directoryId,
          existing.projectId,
        );
      }
    }

    const isProtected =
      body.protected !== undefined ? body.protected : existing.protected;
    const pinned = body.pinned !== undefined ? body.pinned : existing.pinned;

    const purged = isProtected !== existing.protected;
    // The name, the revisions and the row are one write (#Q6440): a save that
    // fails leaves the folio under the name it had. Nothing in here may catch
    // a failed statement and go on, which Postgres refuses (`25P02`): the
    // write's origin, whose lookups do, is read before.
    const origin = await this.historyService.origin();
    const { updated, plan, renamed } = await this.database.transactional(
      async () => {
        const title = await this.reserveTitle(
          existing.id,
          existing,
          desiredTitle,
          directoryId,
        );

        if (purged) {
          await this.historyService.purgeRevisions(existing.id);
          if (isProtected) {
            await this.linkService.syncLinks(this.folioSource(existing), "");
          }
        }

        const action = this.historyService.decideRevisionAction(
          {
            title: existing.title,
            content: existing.content,
            summary: existing.summary,
          },
          { title, content, summary },
        );
        const plan: RevisionPlan | undefined = !action
          ? undefined
          : isRowsFolio(existing.type)
            ? await this.historyService.prepareRevisionLazy(
                existing.id,
                user.id,
                action,
                () => this.tables.encodeSnapshot(existing.id),
                origin,
              )
            : await this.historyService.prepareRevision(
                existing.id,
                user.id,
                action,
                existing.content,
                origin,
              );

        const updated: Folio = {
          ...existing,
          title,
          content,
          summary,
          directoryId: directoryId as string | undefined,
          protected: isProtected,
          pinned,
          searchText: isProtected
            ? ""
            : buildFolioSearchText({ title, summary, content }),
        };
        await this.folios.save(updated);
        return {
          updated,
          plan,
          renamed:
            title !== existing.title ||
            (directoryId ?? undefined) !== existing.directoryId,
        };
      },
    );

    const [, appended, , [stamped], readers] = await Promise.all([
      !isProtected && content !== existing.content
        ? this.bestEffort.run("updateFolio: link sync failed", () =>
            this.linkService.syncLinks(this.folioSource(updated), content),
          )
        : undefined,
      plan
        ? this.bestEffort.run("updateFolio: revision failed", () =>
            this.historyService.recordRevision(updated, user.id, plan),
          )
        : undefined,
      this.logFolio("update", updated, user, {
        change: plan?.action,
      }),
      this.readService.withEpics([updated]),
      this.live.readersOf(updated.projectId),
    ]);
    // After the revision, so a page that reads the history on this frame
    // finds it.
    await this.live.changed(
      {
        projectId: updated.projectId,
        folioId: updated.id,
        updatedAt: stamped.updatedAt,
        tree: renamed || pinned !== existing.pinned || purged,
      },
      readers,
    );

    return {
      ...stamped,
      revisionsChanged: purged || appended?.created === true,
    };
  }

  /**
   * Moves a selection of folios and directories under one parent, every
   * name and row in one transaction (#Q6421): a move that stops half way
   * leaves none of it moved.
   */
  public async moveFolioItems(body: MoveFolioItemsInput) {
    const parentId = await this.resolveDirectoryId(
      body.parentId,
      body.projectId,
    );
    return this.database.transactional(() =>
      this.moveFolioItemsIn(body, parentId),
    );
  }

  protected async moveFolioItemsIn(
    body: MoveFolioItemsInput,
    parentId: string | undefined,
  ) {
    const moved = {
      folios: [] as Array<{
        id: string;
        title: string;
        directoryId?: string;
      }>,
      directories: [] as Array<{
        id: string;
        name: string;
        parentId?: string;
      }>,
    };
    if (body.directoryIds.length) {
      const owned = await this.directories.findMany({
        where: {
          id: { inArray: body.directoryIds },
          projectId: { eq: body.projectId },
        },
      });
      for (const directory of owned) {
        if (directory.parentId === parentId) continue;
        const after = await this.directoryService.move(directory.id, parentId);
        moved.directories.push({
          id: after.id,
          name: after.name,
          parentId: after.parentId ?? undefined,
        });
      }
    }
    const foundFolios = body.folioIds.length
      ? await this.folios.findMany({
          where: {
            id: { inArray: body.folioIds },
            projectId: { eq: body.projectId },
          },
        })
      : [];
    const moving = foundFolios.filter((it) => it.directoryId !== parentId);
    const titles = await this.nameService.moveMany(
      moving.map((it) => ({
        entityId: it.id,
        kind: "folio" as const,
        current: it.title,
      })),
      this.nameService.scopeOf(body.projectId, parentId ?? undefined),
    );
    const kept = moving.filter((it) => titles.get(it.id) === it.title);
    if (kept.length > 0) {
      await this.folios.updateMany(
        {
          id: { inArray: kept.map((it) => it.id) },
          projectId: { eq: body.projectId },
        },
        { directoryId: (parentId ?? null) as string | undefined },
      );
    }
    for (const existing of moving) {
      const title = titles.get(existing.id) ?? existing.title;
      if (title !== existing.title) {
        await this.folios.updateById(existing.id, {
          title,
          directoryId: (parentId ?? null) as string | undefined,
        });
      }
      moved.folios.push({ id: existing.id, title, directoryId: parentId });
    }
    if (moved.folios.length > 0) {
      await this.live.changed({ projectId: body.projectId, tree: true });
    }
    return moved;
  }
}
