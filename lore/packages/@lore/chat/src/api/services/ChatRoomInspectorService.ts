import { ProjectSecurityService, ResourceRegistry } from "@lore/core/api";
import { CardFormat } from "@lore/core/schemas";
import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { $repository } from "alepha/orm";

import { bots } from "../entities/bots.ts";
import { chatMessages } from "../entities/chatMessages.ts";
import type { ChatRoomFileResource } from "../schemas/chatRoomFileResourceSchema.ts";
import type { ChatRoomLinkResource } from "../schemas/chatRoomLinkResourceSchema.ts";
import { ChatBuckets } from "./ChatBuckets.ts";
import { ChatRoomService } from "./ChatRoomService.ts";

type RegisteredResourceKind = ReturnType<ResourceRegistry["all"]>[number];

interface FileCandidate {
  fileId: string;
  messageId: string;
  authorId?: string;
  agent?: string;
  agentId?: string;
  createdAt: string;
}

interface LinkCandidate {
  kind: RegisteredResourceKind;
  shortId: number;
  messageId: string;
  mentionedAt: string;
}

/**
 * Room-wide server-side history reads for the Chat inspector's Files and Links
 * tabs (#Q5602). Every read passes through {@link ChatRoomService.visibleRoom}
 * so a private room stays 404 to non-members, and every link kind checks the
 * caller's permission via {@link ResourceRegistry}.
 */
export class ChatRoomInspectorService {
  public static readonly PAGE = 30;
  protected static readonly MESSAGE_BATCH = 200;
  protected static readonly MAX_SCAN_BATCHES = 25;

  protected readonly messages = $repository(chatMessages);
  protected readonly agents = $repository(bots);
  protected readonly files = $inject(FileService);
  protected readonly rooms = $inject(ChatRoomService);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly security = $inject(ProjectSecurityService);

  /**
   * Attachments posted in a room, newest first, paged on the server. Each
   * returned file points to `/api/files/:id`, which enforces `ChatFileAccess`.
   */
  public async listFiles(
    projectId: number,
    roomId: string,
    userId: string,
    query: { offset?: number; limit?: number } = {},
  ): Promise<{ items: ChatRoomFileResource[]; hasMore: boolean }> {
    const room = await this.rooms.visibleRoom(projectId, roomId, userId);
    const limit = Math.min(
      Math.max(query.limit ?? ChatRoomInspectorService.PAGE, 1),
      100,
    );
    const offset = Math.max(query.offset ?? 0, 0);
    const needed = offset + limit + 1;

    const collected: Array<
      Omit<ChatRoomFileResource, "agentName"> & { agentId?: string }
    > = [];
    let cursor: string | undefined;

    for (
      let batchIndex = 0;
      batchIndex < ChatRoomInspectorService.MAX_SCAN_BATCHES &&
      collected.length < needed;
      batchIndex++
    ) {
      const rows = await this.messages.findMany({
        where: {
          roomId: { eq: room.id },
          deletedAt: { isNull: true },
          attachments: { isNotNull: true },
          ...(cursor ? { id: { lt: cursor } } : {}),
        },
        orderBy: { column: "id", direction: "desc" },
        limit: ChatRoomInspectorService.MESSAGE_BATCH,
        columns: [
          "id",
          "authorId",
          "agent",
          "agentId",
          "createdAt",
          "attachments",
          "cards",
        ],
      });
      if (rows.length === 0) break;
      cursor = rows.at(-1)?.id;

      const candidates: FileCandidate[] = [];
      for (const row of rows) {
        const list = row.attachments ?? [];
        // A mockup's page is drawn by its card, not a file a member shared.
        const pages = new Set(CardFormat.designFiles(row.cards));
        for (const fileId of list) {
          if (pages.has(fileId)) continue;
          candidates.push({
            fileId,
            messageId: row.id,
            ...(row.authorId ? { authorId: row.authorId } : {}),
            ...(row.agent ? { agent: row.agent } : {}),
            ...(row.agentId ? { agentId: row.agentId } : {}),
            createdAt: row.createdAt,
          });
        }
      }

      if (candidates.length > 0) {
        const metadata = await this.loadFileMeta(
          candidates.map((it) => it.fileId),
        );
        for (const entry of candidates) {
          const meta = metadata.get(entry.fileId);
          if (!meta) continue;
          collected.push({
            id: meta.id,
            name: meta.name,
            mimeType: meta.mimeType,
            size: meta.size,
            url: `/api/files/${meta.id}`,
            messageId: entry.messageId,
            ...(entry.authorId ? { authorId: entry.authorId } : {}),
            ...(entry.agent ? { agent: entry.agent } : {}),
            ...(entry.agentId ? { agentId: entry.agentId } : {}),
            createdAt: entry.createdAt,
          });
          if (collected.length >= needed) break;
        }
      }

      if (rows.length < ChatRoomInspectorService.MESSAGE_BATCH) break;
    }

    const page = collected.slice(offset, offset + limit);
    const agentNames = await this.loadAgentNames(
      page.flatMap((it) => (it.agentId ? [it.agentId] : [])),
    );
    const items: ChatRoomFileResource[] = page.map(({ agentId, ...rest }) => ({
      ...rest,
      ...(agentId && agentNames.has(agentId)
        ? { agentName: agentNames.get(agentId) }
        : {}),
    }));

    return { items, hasMore: collected.length > offset + limit };
  }

  /**
   * Lore items referenced in a room (`#Q`, `#F`, `#E`, ...), deduplicated and
   * ordered most recently mentioned first, resolved with title and state via
   * {@link ResourceRegistry} and filtered by the caller's permissions.
   */
  public async listLinks(
    projectId: number,
    roomId: string,
    userId: string,
    query: { offset?: number; limit?: number } = {},
  ): Promise<{ items: ChatRoomLinkResource[]; hasMore: boolean }> {
    const room = await this.rooms.visibleRoom(projectId, roomId, userId);
    const limit = Math.min(
      Math.max(query.limit ?? ChatRoomInspectorService.PAGE, 1),
      100,
    );
    const offset = Math.max(query.offset ?? 0, 0);
    const needed = offset + limit + 1;

    const permittedKinds = await this.permittedKinds(projectId, userId);
    if (permittedKinds.size === 0) {
      return { items: [], hasMore: false };
    }

    const seen = new Set<string>();
    const resolved: ChatRoomLinkResource[] = [];
    let cursor: string | undefined;

    for (
      let batchIndex = 0;
      batchIndex < ChatRoomInspectorService.MAX_SCAN_BATCHES &&
      resolved.length < needed;
      batchIndex++
    ) {
      const rows = await this.messages.findMany({
        where: {
          roomId: { eq: room.id },
          deletedAt: { isNull: true },
          ...(cursor ? { id: { lt: cursor } } : {}),
        },
        orderBy: { column: "id", direction: "desc" },
        limit: ChatRoomInspectorService.MESSAGE_BATCH,
        columns: ["id", "createdAt", "references"],
      });
      if (rows.length === 0) break;
      cursor = rows.at(-1)?.id;

      const batchCandidates: LinkCandidate[] = [];
      for (const row of rows) {
        const refs = row.references ?? [];
        for (const raw of refs) {
          const parsed = this.resources.parseReference(
            raw.startsWith("#") ? raw : `#${raw}`,
          );
          if (!parsed) continue;
          const kind = permittedKinds.get(parsed.kind);
          if (!kind) continue;
          const dedupKey = `${parsed.kind}:${parsed.number}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          batchCandidates.push({
            kind,
            shortId: parsed.number,
            messageId: row.id,
            mentionedAt: row.createdAt,
          });
        }
      }

      if (batchCandidates.length > 0) {
        const hydrated = await this.resolveCandidates(
          projectId,
          batchCandidates,
        );
        for (const item of hydrated) {
          resolved.push(item);
          if (resolved.length >= needed) break;
        }
      }

      if (rows.length < ChatRoomInspectorService.MESSAGE_BATCH) break;
    }

    return {
      items: resolved.slice(offset, offset + limit),
      hasMore: resolved.length > offset + limit,
    };
  }

  protected async permittedKinds(
    projectId: number,
    userId: string,
  ): Promise<Map<string, RegisteredResourceKind>> {
    const candidates = this.resources
      .all()
      .filter((kind) => kind.letter && kind.resolveNumbers && kind.describe);
    const held = await this.security.permissionsIn(projectId, userId);
    const checks = await Promise.all(
      candidates.map(async (kind) => ({
        kind,
        allowed: kind.canRead
          ? await kind.canRead(projectId, (p) => this.security.grants(held, p))
          : this.security.grants(held, kind.permission),
      })),
    );
    const out = new Map<string, RegisteredResourceKind>();
    for (const entry of checks) {
      if (entry.allowed) out.set(entry.kind.kind, entry.kind);
    }
    return out;
  }

  protected async resolveCandidates(
    projectId: number,
    candidates: LinkCandidate[],
  ): Promise<ChatRoomLinkResource[]> {
    const byKind = new Map<
      string,
      { kind: RegisteredResourceKind; numbers: number[] }
    >();
    for (const candidate of candidates) {
      const bucket = byKind.get(candidate.kind.kind) ?? {
        kind: candidate.kind,
        numbers: [],
      };
      bucket.numbers.push(candidate.shortId);
      byKind.set(candidate.kind.kind, bucket);
    }

    const described = new Map<
      string,
      { title: string; status?: string; tag?: string; url?: string }
    >();
    await Promise.all(
      [...byKind.values()].map(async ({ kind, numbers }) => {
        const valid = this.resources.validNumbers(numbers);
        if (valid.length === 0 || !kind.resolveNumbers || !kind.describe) {
          return;
        }
        const idByNumber = await kind.resolveNumbers(projectId, valid);
        const ids = [...new Set(idByNumber.values())];
        if (ids.length === 0) return;
        const refs = await kind.describe(projectId, ids);
        for (const ref of refs) {
          described.set(`${kind.kind}:${ref.shortId}`, {
            title: ref.title,
            ...(ref.status ? { status: ref.status } : {}),
            ...(ref.tag ? { tag: ref.tag } : {}),
            ...(ref.url ? { url: ref.url } : {}),
          });
        }
      }),
    );

    const out: ChatRoomLinkResource[] = [];
    for (const candidate of candidates) {
      const info = described.get(`${candidate.kind.kind}:${candidate.shortId}`);
      if (!info || !candidate.kind.letter) continue;
      out.push({
        kind: candidate.kind.kind,
        letter: candidate.kind.letter,
        shortId: candidate.shortId,
        title: info.title,
        ...(info.status ? { status: info.status } : {}),
        ...(info.tag ? { tag: info.tag } : {}),
        ...(info.url ? { url: info.url } : {}),
        messageId: candidate.messageId,
        mentionedAt: candidate.mentionedAt,
      });
    }
    return out;
  }

  protected async loadFileMeta(
    fileIds: string[],
  ): Promise<
    Map<string, { id: string; name: string; mimeType: string; size: number }>
  > {
    const out = new Map<
      string,
      { id: string; name: string; mimeType: string; size: number }
    >();
    const unique = [...new Set(fileIds)];
    for (let i = 0; i < unique.length; i += 50) {
      const rows = await this.files.fileRepository.findMany({
        where: {
          id: { inArray: unique.slice(i, i + 50) },
          bucket: { eq: ChatBuckets.ATTACHMENT_BUCKET },
        },
        columns: ["id", "name", "mimeType", "size"],
      });
      for (const row of rows) {
        out.set(row.id, row);
      }
    }
    return out;
  }

  protected async loadAgentNames(
    agentIds: string[],
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(agentIds)];
    if (unique.length === 0) return out;
    const rows = await this.agents.findMany(
      {
        where: { id: { inArray: unique } },
        columns: ["id", "name"],
      },
      { force: true },
    );
    for (const row of rows) {
      out.set(row.id, row.name);
    }
    return out;
  }
}
