import { $ownsProject } from "@lore/core/api";
import { signedBotSchema } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider } from "alepha/security";
import { $action, NotFoundError, okSchema } from "alepha/server";

import { folioRevisions } from "../entities/folioRevisions.ts";
import { type Folio, folios } from "../entities/folios.ts";
import { folioColumnInputOptionsSchema } from "../schemas/folioColumnInputOptionsSchema.ts";
import { folioColumnTypeSchema } from "../schemas/folioColumnTypeSchema.ts";
import { folioFileSchema } from "../schemas/folioFileSchema.ts";
import { folioIdParamsSchema } from "../schemas/folioIdParamsSchema.ts";
import { folioListEntrySchema } from "../schemas/folioListEntrySchema.ts";
import { folioListQuerySchema } from "../schemas/folioListQuerySchema.ts";
import { folioRecentEntrySchema } from "../schemas/folioRecentEntrySchema.ts";
import {
  folioLinksSchema,
  folioResourceSchema,
} from "../schemas/folioResourceSchema.ts";
import { folioRowSchema } from "../schemas/folioRowSchema.ts";
import { folioSavedSchema } from "../schemas/folioSavedSchema.ts";
import { folioTreeEntrySchema } from "../schemas/folioTreeEntrySchema.ts";
import { folioTypeSchema } from "../schemas/folioTypeSchema.ts";
import { FolioHistoryService } from "../services/FolioHistoryService.ts";
import { FolioLive } from "../services/FolioLive.ts";
import { FolioReadService } from "../services/FolioReadService.ts";
import { FolioRecentlyDeleted } from "../services/FolioRecentlyDeleted.ts";
import { FolioRevisionService } from "../services/FolioRevisionService.ts";
import { FolioWriteService } from "../services/FolioWriteService.ts";

export class FolioController {
  public static readonly MAX_REF_IDS = FolioReadService.MAX_REF_IDS;
  public static readonly LIST_COLUMNS = FolioReadService.LIST_COLUMNS;

  protected readonly folios = $repository(folios);
  protected readonly recentlyDeleted = $inject(FolioRecentlyDeleted);
  protected readonly historyService = $inject(FolioHistoryService);
  protected readonly readService = $inject(FolioReadService);
  protected readonly writeService = $inject(FolioWriteService);
  protected readonly revisionService = $inject(FolioRevisionService);
  protected readonly live = $inject(FolioLive);
  protected readonly owned = $inject(OwnedResourceProvider);

  protected ownsProject(requires: string | string[]) {
    return $ownsProject({ requires, param: "projectId" });
  }

  protected ownsProjectFromQuery(requires: string | string[]) {
    return $ownsProject({ requires, param: "projectId", from: "query" });
  }

  protected ownsProjectFromBody(requires: string | string[]) {
    return $ownsProject({ requires, param: "projectId", from: "body" });
  }

  protected ownsFolio(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.folios,
      param: "id",
    });
  }

  protected ownsProjectFromBodyForKnowledge(requires: string | string[]) {
    return $ownsProject({
      requires,
      param: "projectId",
      from: "body",
      capability: "remember",
    });
  }

  protected ownsFolioForKnowledge(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.folios,
      param: "id",
      capability: "remember",
    });
  }

  protected readonly detailQuerySchema = z.object({
    withLinks: z.boolean().optional(),
    withPath: z.boolean().optional(),
    withAttachments: z.boolean().optional(),
    withEpic: z.boolean().optional(),
    withLastWrite: z.boolean().optional(),
  });

  list = $action({
    path: "/list",
    method: "GET",
    use: [this.ownsProjectFromQuery("folio:read")],
    description: "List the project's folios (newest first).",
    schema: {
      query: folioListQuerySchema,
      response: z.array(folioListEntrySchema),
    },
    handler: async ({ query }) => this.readService.list(query),
  });

  listFolioRefs = $action({
    use: [this.ownsProject("folio:read")],
    method: "GET",
    description: "Titles of the folios with the given per-project shortIds.",
    path: "/projects/:projectId/folios/refs",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({ shortIds: z.string() }),
      response: z.array(
        z.object({
          shortId: z.integer(),
          title: z.string(),
          type: folioTypeSchema,
          file: folioFileSchema.optional(),
        }),
      ),
    },
    handler: async ({ params, query }) =>
      this.readService.listFolioRefs(params.projectId, query.shortIds),
  });

  tree = $action({
    use: [this.ownsProject("folio:read")],
    method: "GET",
    description: "Every folio of the project, without bodies, for the tree.",
    path: "/projects/:projectId/folios/tree",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.array(folioTreeEntrySchema),
    },
    handler: async ({ params }) =>
      this.readService.treeEntries(params.projectId),
  });

  listRecentFolios = $action({
    use: [this.ownsProject("folio:read")],
    method: "GET",
    description: "The folios changed last, with who changed each.",
    path: "/projects/:projectId/folios/recent",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({ limit: z.integer().min(1).max(50).optional() }),
      response: z.array(folioRecentEntrySchema),
    },
    handler: async ({ params, query, user }) =>
      this.readService.recent(params.projectId, query.limit ?? 5, user),
  });

  index = $action({
    path: "/index/:projectId",
    method: "GET",
    use: [this.ownsProject("folio:read")],
    description: "The newest folios of the project, without bodies.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        limit: z.integer().min(1).max(200),
        pinnedContent: z.boolean().optional(),
      }),
      response: z.array(folioTreeEntrySchema),
    },
    handler: async ({ params, query }) =>
      this.readService.treeEntries(
        params.projectId,
        query.limit,
        query.pinnedContent ?? false,
      ),
  });

  getByShortId = $action({
    method: "GET",
    use: [this.ownsProject("folio:read")],
    description: "Get a single folio by its per-project shortId.",
    path: "/projects/:projectId/folios/:shortId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        shortId: z.integer(),
      }),
      query: this.detailQuerySchema,
      response: folioResourceSchema,
    },
    handler: async ({ params, query, user }) =>
      this.readService.getByShortId(
        params.projectId,
        params.shortId,
        query,
        user,
      ),
  });

  getDetail = $action({
    path: "/getDetail/:id",
    method: "GET",
    use: [this.ownsFolio("folio:read")],
    description: "Get a single folio by id, with the extras asked for.",
    schema: {
      params: folioIdParamsSchema,
      query: this.detailQuerySchema,
      response: folioResourceSchema,
    },
    handler: async ({ query, user }) =>
      this.readService.detailOf(this.owned.get<Folio>(), query, user),
  });

  public async idOfShortId(
    projectId: number,
    shortId: number,
  ): Promise<string | undefined> {
    return this.readService.idOfShortId(projectId, shortId);
  }

  get = $action({
    path: "/get/:id",
    method: "GET",
    use: [this.ownsFolio("folio:read")],
    description: "Get a single folio by id.",
    schema: {
      params: folioIdParamsSchema,
      response: folioRowSchema,
    },
    handler: async () =>
      (await this.readService.withEpics([this.owned.get<Folio>()]))[0],
  });

  getLinks = $action({
    path: "/getLinks/:id",
    method: "GET",
    use: [this.ownsFolio("folio:read")],
    description: "Get wiki-link outbound + inbound refs for a folio.",
    schema: {
      params: folioIdParamsSchema,
      response: folioLinksSchema,
    },
    handler: async () => this.readService.getLinks(this.owned.get<Folio>()),
  });

  create = $action({
    method: "POST",
    path: "/create",
    use: [this.ownsProjectFromBodyForKnowledge("folio:write")],
    description: "Create a new folio.",
    schema: {
      body: z.object({
        title: z.string().min(1).max(200),
        content: z.string().optional(),
        summary: z.string().max(500).optional(),
        projectId: z.integer(),
        directoryId: z.uuid().nullable().optional(),
        protected: z.boolean().optional(),
        pinned: z.boolean().optional(),
        type: folios.schema.shape.type.optional(),
        columns: z
          .array(
            z.object({
              name: z.string(),
              type: folioColumnTypeSchema,
              options: folioColumnInputOptionsSchema.optional(),
            }),
          )
          .max(50)
          .optional(),
        copyTableFrom: z.uuid().optional(),
        /**
         * A `file` folio's uploaded file, and the name it downloads under:
         * the title when omitted.
         */
        fileId: z.uuid().optional(),
        fileName: z.string().min(1).max(200).optional(),
      }),
      response: folioSavedSchema,
    },
    handler: async ({ body, user }) => this.writeService.create(body, user),
  });

  update = $action({
    method: "POST",
    path: "/update/:id",
    use: [this.ownsFolioForKnowledge("folio:write")],
    description: "Update a folio.",
    schema: {
      params: folioIdParamsSchema,
      body: z.object({
        title: z.string().min(1).max(200).optional(),
        content: z.string().optional(),
        expectedVersion: z.integer().nonnegative().optional(),
        summary: z.string().max(500).optional(),
        directoryId: z.uuid().nullable().optional(),
        protected: z.boolean().optional(),
        pinned: z.boolean().optional(),
      }),
      response: folioSavedSchema,
    },
    handler: async ({ body, user }) =>
      this.writeService.update(this.owned.get<Folio>(), body, user),
  });

  moveFolioItems = $action({
    method: "POST",
    path: "/folios/move",
    use: [this.ownsProjectFromBodyForKnowledge("folio:write")],
    description:
      "Move several folios and directories into one directory, or the project root, in one request.",
    schema: {
      body: z.object({
        projectId: z.integer(),
        folioIds: z.array(z.uuid()).max(500),
        directoryIds: z.array(z.uuid()).max(500),
        parentId: z.uuid().nullable(),
      }),
      response: z.object({
        folios: z.array(
          z.object({
            id: z.uuid(),
            title: z.string(),
            directoryId: z.uuid().optional(),
          }),
        ),
        directories: z.array(
          z.object({
            id: z.uuid(),
            name: z.string(),
            parentId: z.uuid().optional(),
          }),
        ),
      }),
    },
    handler: async ({ body }) => this.writeService.moveFolioItems(body),
  });

  delete = $action({
    method: "POST",
    path: "/delete/:id",
    use: [this.ownsFolioForKnowledge("folio:write")],
    description: "Delete a folio.",
    schema: {
      params: folioIdParamsSchema,
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const folio = this.owned.get<Folio>();
      await this.recentlyDeleted.delete(params.id);
      await this.writeService.logFolio("delete", folio, user);
      await this.live.changed({
        projectId: folio.projectId,
        folioId: folio.id,
        tree: true,
      });
      return { ok: true };
    },
  });

  listDeletedFolios = $action({
    method: "GET",
    path: "/folios/deleted",
    use: [this.ownsProjectFromQuery("folio:read")],
    description:
      "List a project's deleted folios, restorable for 30 days after their deletion.",
    schema: {
      query: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(
          z.object({
            id: z.uuid(),
            shortId: z.integer(),
            title: z.string(),
            type: folios.schema.shape.type,
            deletedAt: z.datetime(),
          }),
        ),
        retentionDays: z.integer(),
      }),
    },
    handler: async ({ query }) => ({
      items: (await this.recentlyDeleted.list(query.projectId)).map(
        (folio) => ({
          id: folio.id,
          shortId: folio.shortId,
          title: folio.title,
          type: folio.type,
          deletedAt: folio.deletedAt as string,
        }),
      ),
      retentionDays: FolioRecentlyDeleted.RETENTION_DAYS,
    }),
  });

  restoreFolio = $action({
    method: "POST",
    path: "/folios/deleted/:id/restore",
    use: [this.ownsProjectFromBodyForKnowledge("folio:write")],
    description: "Restore a deleted folio.",
    schema: {
      params: folioIdParamsSchema,
      body: z.object({ projectId: z.integer() }),
      response: z.object({
        id: z.uuid(),
        shortId: z.integer(),
        title: z.string(),
        directoryId: z.uuid().optional(),
      }),
    },
    handler: async ({ params, body, user }) => {
      const folio = await this.recentlyDeleted.restore(
        body.projectId,
        params.id,
      );
      await this.writeService.logFolio("restore", folio, user);
      return {
        id: folio.id,
        shortId: folio.shortId,
        title: folio.title,
        directoryId: folio.directoryId ?? undefined,
      };
    },
  });

  purgeFolio = $action({
    method: "POST",
    path: "/folios/deleted/:id/purge",
    use: [this.ownsProjectFromBodyForKnowledge("folio:write")],
    description: "Delete a deleted folio for good.",
    schema: {
      params: folioIdParamsSchema,
      body: z.object({ projectId: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, body }) => {
      await this.recentlyDeleted.deletePermanently(body.projectId, params.id);
      return { ok: true };
    },
  });

  listProjectActivity = $action({
    method: "GET",
    use: [this.ownsProjectFromQuery("folio:read")],
    path: "/folios/activity",
    description:
      "Recent folio activity in a project (revisions across all folios, newest first).",
    schema: {
      query: z.object({
        projectId: z.integer(),
        limit: z.integer().min(1).max(100).optional(),
      }),
      response: z.object({
        items: z.array(
          z.object({
            id: z.uuid(),
            at: z.string(),
            action: folioRevisions.schema.shape.action,
            byUserId: z.uuid().optional(),
            byUsername: z.string().optional(),
            byAvatarUrl: z.string().optional(),
            bot: signedBotSchema.optional(),
            folioId: z.uuid(),
            folioShortId: z.integer(),
            folioTitle: z.string(),
          }),
        ),
      }),
    },
    handler: async ({ query, user }) =>
      this.revisionService.listProjectActivity(
        query.projectId,
        query.limit,
        user,
      ),
  });

  listHistory = $action({
    method: "GET",
    use: [this.ownsFolio("folio:read")],
    path: "/folios/:id/history",
    description: "List the revision history of a folio (newest first).",
    schema: {
      params: folioIdParamsSchema,
      response: z.array(
        z.object({
          id: z.uuid(),
          at: z.string(),
          action: folioRevisions.schema.shape.action,
          source: folioRevisions.schema.shape.source,
          pinned: z.boolean(),
          titleSnapshot: z.string(),
          summarySnapshot: z.string(),
          contentSnapshot: z.string(),
          createdAt: z.string(),
          folioId: z.uuid(),
          byUserId: z.uuid().optional(),
          byUsername: z.string().optional(),
          byAvatarUrl: z.string().optional(),
          bot: signedBotSchema.optional(),
          linesAdded: z.integer(),
          linesRemoved: z.integer(),
          words: z.integer(),
          wordsBefore: z.integer(),
          previousTitle: z.string().optional(),
        }),
      ),
    },
    handler: async ({ user }) =>
      this.revisionService.listHistory(this.owned.get<Folio>(), user),
  });

  revertHistory = $action({
    method: "POST",
    use: [this.ownsFolioForKnowledge("folio:write")],
    path: "/folios/:id/history/:revisionId/revert",
    description: "Revert a folio to a prior revision (creates a new revision).",
    schema: {
      params: z.object({
        id: z.uuid(),
        revisionId: z.uuid(),
      }),
      response: folioRowSchema,
    },
    handler: async ({ params, user }) =>
      this.revisionService.revertHistory(
        this.owned.get<Folio>(),
        params.revisionId,
        user,
      ),
  });

  keepVersion = $action({
    method: "POST",
    use: [this.ownsFolioForKnowledge("folio:write")],
    path: "/folios/:id/keep",
    description:
      "Keep the folio as it is now: its newest revision outlives the history's cap.",
    schema: {
      params: folioIdParamsSchema,
      response: okSchema,
    },
    handler: async ({ params }) => ({
      ok: await this.historyService.keepLatest(params.id),
    }),
  });

  pinHistory = $action({
    method: "POST",
    use: [this.ownsFolioForKnowledge("folio:write")],
    path: "/folios/:id/history/:revisionId/pin",
    description: "Toggle pin on a folio revision.",
    schema: {
      params: z.object({
        id: z.uuid(),
        revisionId: z.uuid(),
      }),
      body: z.object({ pinned: z.boolean() }),
      response: okSchema,
    },
    handler: async ({ params, body }) => {
      const folio = this.owned.get<Folio>();
      const revision = await this.historyService.findRevision(
        params.revisionId,
      );
      if (!revision || revision.folioId !== folio.id) {
        throw new NotFoundError("Revision not found");
      }
      await this.historyService.setPinned(revision.id, body.pinned);
      return { ok: true };
    },
  });
}
