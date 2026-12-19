import { type ResourceRef, ResourceLinkService } from "@lore/core/api";
import type { LinkSourceKind, LinkTargetKind } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { folioDirectories } from "../entities/folioDirectories.ts";
import { folios } from "../entities/folios.ts";

/**
 * The columns of `folio_directories` any ancestor walk needs — the tree
 * edge (`parentId`) plus what a breadcrumb segment displays.
 */
export type DirectoryRow = {
  id: string;
  shortId: number;
  name: string;
  parentId?: string;
};

/**
 * Resolves the project's directories, once per request at most. See
 * `FolioReadService.directoryMapLoader`.
 */
export type DirectoryMapLoader = () => Promise<Map<string, DirectoryRow>>;

/**
 * Resolves outbound and inbound `[[wiki-link]]` references for a folio.
 */
export class FolioLinkResolver {
  protected readonly folios = $repository(folios);
  protected readonly directories = $repository(folioDirectories);
  protected readonly linkService = $inject(ResourceLinkService);

  /**
   * Resolve outbound + inbound `[[wiki-link]]` refs for a folio into
   * `{ kind, shortId, title }` pairs. Caller is responsible for the
   * membership check on the folio itself.
   */
  public async resolveLinks(
    folioId: string,
    projectId: number,
    loadDirectories: DirectoryMapLoader,
  ) {
    const [out, inb] = await Promise.all([
      this.linkService.findOutbound({ kind: "folio", id: folioId }),
      this.linkService.findInbound(folioId),
    ]);

    const outFolioIds = out
      .filter((l) => l.targetType === "folio")
      .map((l) => l.toId);
    const inboundFolioIds = inb
      .filter((l) => l.fromType === "folio")
      .map((l) => l.fromId);
    const idsByKind = (rows: Array<{ kind: string; id: string }>) => {
      const grouped = new Map<string, string[]>();
      for (const row of rows) {
        if (row.kind === "folio") continue;
        grouped.set(row.kind, [...(grouped.get(row.kind) ?? []), row.id]);
      }
      return grouped;
    };
    const describeAll = async (grouped: Map<string, string[]>) => {
      const refs = new Map<string, ResourceRef>();
      await Promise.all(
        [...grouped].map(async ([kind, ids]) => {
          for (const ref of await this.linkService.describe(
            kind,
            projectId,
            ids,
          )) {
            refs.set(`${kind}:${ref.id}`, ref);
          }
        }),
      );
      return refs;
    };

    const [folioRefs, inboundRefs, outRefs, inRefs] = await Promise.all([
      outFolioIds.length
        ? this.folios.findMany({
            where: { id: { inArray: outFolioIds } },
            columns: ["id", "shortId", "title", "directoryId", "projectId"],
          })
        : [],
      // Folio SOURCES only. Since links went polymorphic an inbound row
      // can come from a quest or an epic, whose stringified integer ids
      // must never be handed to the folios repository as UUIDs.
      inboundFolioIds.length
        ? this.folios.findMany({
            where: { id: { inArray: inboundFolioIds } },
            columns: ["id", "shortId", "title", "directoryId", "projectId"],
          })
        : [],
      describeAll(
        idsByKind(out.map((l) => ({ kind: l.targetType, id: l.toId }))),
      ),
      describeAll(
        idsByKind(inb.map((l) => ({ kind: l.fromType, id: l.fromId }))),
      ),
    ]);

    const projectIds = new Set<number>();
    for (const f of folioRefs) projectIds.add(f.projectId);
    for (const f of inboundRefs) projectIds.add(f.projectId);
    const dirById = projectIds.size
      ? new Map(await loadDirectories())
      : new Map<string, DirectoryRow>();
    const extraProjectIds = [...projectIds].filter((p) => p !== projectId);
    if (extraProjectIds.length > 0) {
      const extra = (await this.directories.findMany({
        where: { projectId: { inArray: extraProjectIds } },
        columns: ["id", "shortId", "name", "parentId"],
      })) as DirectoryRow[];
      for (const d of extra) dirById.set(d.id, d);
    }
    const pathOf = (
      directoryId: string | undefined | null,
    ): { shortId: number; name: string }[] | undefined => {
      if (!directoryId) return undefined;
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
      return chain.length ? chain : undefined;
    };

    const folioById = new Map(folioRefs.map((r) => [r.id, r]));
    const inboundById = new Map(inboundRefs.map((r) => [r.id, r]));

    type InRef = {
      kind: LinkSourceKind;
      shortId: number;
      title: string;
      path?: { shortId: number; name: string }[];
    };
    type OutRef = {
      kind: LinkTargetKind;
      shortId: number;
      title: string;
      path?: { shortId: number; name: string }[];
      tag?: string;
      url?: string;
    };
    const outbound: OutRef[] = [];
    for (const l of out) {
      if (l.targetType === "folio") {
        const ref = folioById.get(l.toId);
        if (ref)
          outbound.push({
            kind: "folio",
            shortId: ref.shortId,
            title: ref.title,
            path: pathOf(ref.directoryId),
          });
        continue;
      }
      const ref = outRefs.get(`${l.targetType}:${l.toId}`);
      if (ref)
        outbound.push({
          kind: l.targetType,
          shortId: ref.shortId,
          title: ref.title,
          ...(ref.tag !== undefined ? { tag: ref.tag } : {}),
          ...(ref.url !== undefined ? { url: ref.url } : {}),
        });
    }
    return {
      outbound,
      inbound: inb.flatMap((l): InRef[] => {
        if (l.fromType !== "folio") {
          const ref = inRefs.get(`${l.fromType}:${l.fromId}`);
          return ref
            ? [{ kind: l.fromType, shortId: ref.shortId, title: ref.title }]
            : [];
        }
        const ref = inboundById.get(l.fromId);
        return ref
          ? [
              {
                kind: "folio" as const,
                shortId: ref.shortId,
                title: ref.title,
                path: pathOf(ref.directoryId),
              },
            ]
          : [];
      }),
    };
  }
}
