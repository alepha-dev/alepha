import { $inject } from "alepha";
import { $repository, DatabaseProvider } from "alepha/orm";

import { splitMarkdownCode } from "../../schemas/markdownCodeSegments.ts";
import { collectKeysetPages } from "../chunkList.ts";
import { type FolioLink, folioLinks } from "../entities/folioLinks.ts";
import {
  ResourceRegistry,
  type ResourceRef,
} from "../resources/ResourceRegistry.ts";
import type { LinkRelation } from "../schemas/linkRelationSchema.ts";
import type { LinkSourceKind } from "../schemas/linkSourceKindSchema.ts";
import type { LinkTargetKind } from "../schemas/linkTargetKindSchema.ts";

/**
 * A `[[#Q12]]` token, parsed. The letter names the kind and the number is
 * the per-project id that kind is addressed by: a folio's, quest's or
 * feedback item's `shortId`, an epic's or release's `number`.
 */
export interface ParsedToken {
  /**
   * The registered kind its letter names (`quest` for `Q`).
   */
  type: string;
  id: number;
  /**
   * The token as written, between the `[[` and `]]`.
   */
  raw: string;
}

/**
 * What a `[[...]]` reference was found IN. `id` is stringified into
 * `folio_links.from_id`, which holds ids from four different tables.
 */
export interface LinkSource {
  kind: LinkSourceKind;
  id: string | number;
  projectId: number;
}

/**
 * Core's link graph: parse, resolve and persist the `[[#Q12]]` references
 * between resources, over `folio_links` (the table kept its name when it
 * became every resource's graph, #E75 #Q2610). `FolioController`,
 * `QuestService` and the epic controller call
 * {@link ResourceLinkService.syncLinks} on every write to keep it in step with
 * the body that was just stored.
 *
 * One grammar, since epic #32: `#<LETTER><integer>`, project-scoped. The
 * letter names a kind through the {@link ResourceRegistry}, so this service
 * reads no module's table: each kind resolves its own numbers and describes
 * its own rows. A letter no registered module claims is not a reference here:
 * no row is written for it, and the reader shows it as plain text. Anything
 * else between `[[` and `]]` is not a reference either, and the reader shows
 * it as a broken link rather than as prose, because a visible break beats a
 * silent one.
 *
 * The title, path, anchor and `blob:` forms that used to parse here, and the
 * five hundred lines that resolved them, went with the purge of epic #32
 * (quest #1808). An id needs no rewriter behind it: it survives a rename, a
 * move and a re-import unchanged.
 */
export class ResourceLinkService {
  /**
   * Maximum number of outbound `[[...]]` references parsed from a single
   * body. Hard ceiling so a pathological note can't blow up the link table
   * or the resolution query budget.
   */
  protected readonly MAX_LINKS_PER_FOLIO = 200;

  protected readonly database = $inject(DatabaseProvider);
  protected readonly links = $repository(folioLinks);
  protected readonly resources = $inject(ResourceRegistry);

  /**
   * Extract `[[...]]` tokens from markdown content into structured
   * {@link ParsedToken}s. Stops at `this.MAX_LINKS_PER_FOLIO` matches so a
   * runaway note can't cost unbounded resolution work. Dedupes by kind and
   * number so the same token written twice produces one link.
   *
   * Fenced blocks and inline code spans are held out. A regex cannot see a
   * fence, and the reader has skipped code since #1261
   * (`rewriteWikiLinks`); until this side did the same, a token quoted
   * inside backticks wrote an edge into the graph that no page ever showed
   * as a link. Same splitter as the reader, so the two agree on what code is.
   */
  public parseTokens(content: string): ParsedToken[] {
    const out: ParsedToken[] = [];
    if (!content) return out;
    const seen = new Set<string>();
    for (const segment of splitMarkdownCode(content)) {
      if (segment.code) continue;
      const re = /\[\[([^\]\n]+)\]\]/g;
      let match: RegExpExecArray | null = re.exec(segment.text);
      while (match !== null) {
        const parsed = this.parseToken(match[1]);
        if (parsed) {
          const dedupKey = this.tokenKey(parsed);
          if (!seen.has(dedupKey)) {
            seen.add(dedupKey);
            out.push(parsed);
            if (out.length >= this.MAX_LINKS_PER_FOLIO) return out;
          }
        }
        match = re.exec(segment.text);
      }
    }
    return out;
  }

  /**
   * Parse a single raw token body (between `[[` and `]]`). `undefined` for
   * anything that is not `#<LETTER><integer>`: a blank, a title, a path, a
   * `quest:` prefix or an anchor is not a reference and writes no row.
   */
  public parseToken(raw: string): ParsedToken | undefined {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const typed = this.resources.parseReference(trimmed);
    if (!typed) return undefined;
    return { type: typed.kind, id: typed.number, raw: trimmed };
  }

  /**
   * The identity of a token for dedup: same kind, same number. What
   * `parseTokens` dedupes on, so `[[#F12]]` and `[[#f12]]` are one link.
   */
  public tokenKey(token: ParsedToken): string {
    return `${token.type}:${token.id}`;
  }

  /**
   * Resolve a list of tokens into target rows scoped to the source's
   * project. Returns the deduped set of `{ targetType, toId }` pairs. A
   * folio's self-link is filtered out; a number nothing answers to is
   * dropped, and the reader shows it broken.
   */
  public async resolveTokenIds(
    tokens: ParsedToken[],
    projectId: number,
    source?: { kind: string; id: string },
  ): Promise<Array<{ targetType: LinkTargetKind; toId: string }>> {
    if (tokens.length === 0) return [];
    const maps = await this.buildLookupMaps(tokens, projectId);

    const seen = new Set<string>();
    const resolved: Array<{ targetType: LinkTargetKind; toId: string }> = [];
    for (const token of tokens) {
      const toId = maps.get(token.type)?.get(token.id);
      if (!toId) continue;
      // Self-link suppression is folio-only, as it always was: a folio's
      // `toId` is a UUID, and a quest naming its own number keeps its row.
      if (
        source?.kind === "folio" &&
        token.type === "folio" &&
        toId === source.id
      ) {
        continue;
      }
      const dedupKey = `${token.type}:${toId}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      resolved.push({ targetType: token.type as LinkTargetKind, toId });
    }
    return resolved;
  }

  /**
   * Per kind, the per-project number → the value stored in
   * `folio_links.to_id`, read once per sync, for the kinds the tokens
   * actually name: a body with only `#Q` refs never reads folios. Each kind
   * resolves its own numbers.
   */
  protected async buildLookupMaps(
    tokens: ParsedToken[],
    projectId: number,
  ): Promise<Map<string, Map<number, string>>> {
    const numbers = new Map<string, Set<number>>();
    for (const token of tokens) {
      let wanted = numbers.get(token.type);
      if (!wanted) {
        wanted = new Set();
        numbers.set(token.type, wanted);
      }
      wanted.add(token.id);
    }
    // Every kind at once (#Q2637): a body naming quests and folios used to
    // wait for the quests before it asked for the folios.
    return new Map(
      await Promise.all(
        [...numbers].map(async ([kind, wanted]) => {
          const resolve = this.resources.get(kind)?.resolveNumbers;
          const valid = this.resources.validNumbers([...wanted]);
          return [
            kind,
            resolve && valid.length > 0
              ? await resolve(projectId, valid)
              : new Map(),
          ] as [string, Map<number, string>];
        }),
      ),
    );
  }

  /**
   * Replace the set of outbound links of a source with the references parsed
   * from the supplied content. Idempotent and atomic (#Q5473): delete and
   * insert run in a single transaction so a failure mid-sync never leaves a
   * source with wiped links. Callers run it after their main write, through
   * `BestEffort` (#Q2555).
   *
   * ⚠️ **Pass `created` on a create path.** The source id is brand new there,
   * so the DELETE below cannot match a row — skipping it saves a statement on
   * every create.
   *
   * ⚠️ It is a CREATE flag, not a "there is nothing to insert" flag. The
   * update path needs the delete unconditionally, because previous links may
   * exist and the new body may carry none - that is exactly the edit that has
   * to remove them. Getting this wrong leaves a link the reader can still see
   * pointing at something the body no longer mentions.
   */
  public async syncLinks(
    source: LinkSource,
    content: string,
    opts: { created?: boolean } = {},
  ): Promise<void> {
    const fromId = String(source.id);
    const tokens = this.parseTokens(content);
    const targets = await this.resolveTokenIds(tokens, source.projectId, {
      kind: source.kind,
      id: fromId,
    });

    if (opts.created && targets.length === 0) return;

    await this.database.transactional(async () => {
      if (!opts.created) {
        // Mentions only: a `filed` row is an explicit act no body holds, and
        // an epic whose description is saved must keep the folios it files
        // (#Q2626).
        await this.links.deleteMany({
          fromType: { eq: source.kind },
          fromId: { eq: fromId },
          relation: { isNull: true },
        });
      }

      if (targets.length === 0) return;

      await this.links.createMany(
        targets.map((target) => ({
          fromType: source.kind,
          fromId,
          toId: target.toId,
          targetType: target.targetType,
        })),
      );
    });
  }

  /**
   * File `child` under `parent` (an epic files a folio, #Q2626): one
   * `filed` row, and the only one of that parent kind for the child, so a
   * folio is filed under one epic at most, as it was when the filing was a
   * column. Returns whether anything changed.
   */
  public async file(
    parent: { kind: LinkSourceKind; id: string | number },
    child: { kind: LinkTargetKind; id: string },
  ): Promise<boolean> {
    const current = await this.filedParents(parent.kind, child.kind, [
      child.id,
    ]);
    if (current.get(child.id) === String(parent.id)) return false;
    await this.database.transactional(async () => {
      await this.links.deleteMany({
        fromType: { eq: parent.kind },
        targetType: { eq: child.kind },
        toId: { eq: child.id },
        relation: { eq: "filed" },
      });
      await this.links.create({
        fromType: parent.kind,
        fromId: String(parent.id),
        targetType: child.kind,
        toId: child.id,
        relation: "filed",
      });
    });
    return true;
  }

  /**
   * Rewrite the MIRROR rows of `relation` that point at one target: after
   * this, exactly `sourceIds` of `sourceKind` hold a `relation` row onto it
   * (#E153). Plan's Requirements keeps the truth in its own tables (a use
   * case's actors, its covering epics) and calls this after writing them, so
   * backlinks and `[[#U7]]` reads see the edge.
   *
   * Delete and insert run in one transaction (#Q5473); callers run it after
   * commit through `BestEffort`.
   */
  public async mirrorInbound(
    relation: Exclude<LinkRelation, "filed">,
    target: { kind: LinkTargetKind; id: string | number },
    sourceKind: LinkSourceKind,
    sourceIds: readonly (string | number)[],
  ): Promise<void> {
    const ids = [...new Set(sourceIds.map(String))];
    await this.database.transactional(async () => {
      await this.links.deleteMany({
        fromType: { eq: sourceKind },
        targetType: { eq: target.kind },
        toId: { eq: String(target.id) },
        relation: { eq: relation },
      });
      if (ids.length === 0) return;
      await this.links.createMany(
        ids.map((fromId) => ({
          fromType: sourceKind,
          fromId,
          targetType: target.kind,
          toId: String(target.id),
          relation,
        })),
      );
    });
  }

  /**
   * Rewrite the MIRROR rows of `relation` one source holds: after this, it
   * points at exactly `targetIds` of `targetKind` (#E153: a requirement's
   * `source` folio). Same transaction and healing as {@link mirrorInbound}.
   */
  public async mirrorOutbound(
    relation: Exclude<LinkRelation, "filed">,
    source: { kind: LinkSourceKind; id: string | number },
    targetKind: LinkTargetKind,
    targetIds: readonly (string | number)[],
  ): Promise<void> {
    const ids = [...new Set(targetIds.map(String))];
    await this.database.transactional(async () => {
      await this.links.deleteMany({
        fromType: { eq: source.kind },
        fromId: { eq: String(source.id) },
        targetType: { eq: targetKind },
        relation: { eq: relation },
      });
      if (ids.length === 0) return;
      await this.links.createMany(
        ids.map((toId) => ({
          fromType: source.kind,
          fromId: String(source.id),
          targetType: targetKind,
          toId,
          relation,
        })),
      );
    });
  }

  /**
   * The rows of one mirror relation pointing at `targetIds` of `targetKind`
   * (#E153): the epics covering some use cases.
   */
  public async relationsTo(
    relation: Exclude<LinkRelation, "filed">,
    targetKind: LinkTargetKind,
    targetIds: readonly string[],
  ): Promise<FolioLink[]> {
    const unique = [...new Set(targetIds)];
    if (unique.length === 0) return [];
    return await collectKeysetPages((limit, afterId) =>
      this.links.findMany({
        where: {
          targetType: { eq: targetKind },
          toId: { inArray: unique },
          relation: { eq: relation },
          ...(afterId !== undefined ? { id: { gt: afterId } } : {}),
        },
        orderBy: [{ column: "id", direction: "asc" }],
        limit,
      }),
    );
  }

  /**
   * The rows of one mirror relation a set of sources holds (#E153): the use
   * cases an epic covers.
   */
  public async relationsFrom(
    relation: Exclude<LinkRelation, "filed">,
    sourceKind: LinkSourceKind,
    sourceIds: readonly string[],
    targetKind: LinkTargetKind,
  ): Promise<FolioLink[]> {
    const unique = [...new Set(sourceIds)];
    if (unique.length === 0) return [];
    return await this.links.findMany({
      where: {
        fromType: { eq: sourceKind },
        fromId: { inArray: unique },
        targetType: { eq: targetKind },
        relation: { eq: relation },
      },
    });
  }

  /**
   * Add or remove one row of a relation that IS its own store (#E153: an
   * epic `covers` a use case). Answers whether anything changed.
   */
  public async setRelation(
    relation: Exclude<LinkRelation, "filed">,
    source: { kind: LinkSourceKind; id: string },
    target: { kind: LinkTargetKind; id: string },
    present: boolean,
  ): Promise<boolean> {
    const where = {
      fromType: { eq: source.kind },
      fromId: { eq: source.id },
      targetType: { eq: target.kind },
      toId: { eq: target.id },
      relation: { eq: relation },
    };
    const existing = await this.links.findMany({ where, limit: 1 });
    if (present === existing.length > 0) return false;
    if (present) {
      await this.links.create({
        fromType: source.kind,
        fromId: source.id,
        targetType: target.kind,
        toId: target.id,
        relation,
      });
    } else {
      await this.links.deleteMany(where);
    }
    return true;
  }

  /**
   * Drop every link row pointing at targets that are being deleted, mirror
   * and mention alike, whatever the source: a deleted use case is covered by
   * no epic. Mentions of it read as broken links where they are written.
   */
  public async deleteMirrorsTo(
    targetKind: LinkTargetKind,
    targetIds: readonly (string | number)[],
  ): Promise<void> {
    const unique = [...targetIds].map(String);
    if (unique.length === 0) return;
    await this.links.deleteMany({
      targetType: { eq: targetKind },
      toId: { inArray: unique },
      relation: { inArray: ["actor", "covers", "source"] },
    });
  }

  /**
   * Take `child` out of `parent`. Returns whether it was filed there.
   */
  public async unfile(
    parent: { kind: LinkSourceKind; id: string | number },
    child: { kind: LinkTargetKind; id: string },
  ): Promise<boolean> {
    const current = await this.filedParents(parent.kind, child.kind, [
      child.id,
    ]);
    if (current.get(child.id) !== String(parent.id)) return false;
    await this.links.deleteMany({
      fromType: { eq: parent.kind },
      fromId: { eq: String(parent.id) },
      targetType: { eq: child.kind },
      toId: { eq: child.id },
      relation: { eq: "filed" },
    });
    return true;
  }

  /**
   * Which parent of `parentKind` files each child: child id to parent id.
   * A child filed nowhere is absent.
   */
  public async filedParents(
    parentKind: LinkSourceKind,
    childKind: LinkTargetKind,
    childIds: readonly string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(childIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.links.findMany({
      where: {
        fromType: { eq: parentKind },
        targetType: { eq: childKind },
        toId: { inArray: unique },
        relation: { eq: "filed" },
      },
      columns: ["fromId", "toId"],
    });
    return new Map(rows.map((row) => [row.toId, row.fromId]));
  }

  /**
   * The ids of every child of `childKind` one parent files.
   */
  public async filedChildren(
    parent: { kind: LinkSourceKind; id: string | number },
    childKind: LinkTargetKind,
  ): Promise<string[]> {
    const rows = await this.links.findMany({
      where: {
        fromType: { eq: parent.kind },
        fromId: { eq: String(parent.id) },
        targetType: { eq: childKind },
        relation: { eq: "filed" },
      },
      columns: ["toId"],
    });
    return rows.map((row) => row.toId);
  }

  /**
   * Drop the filings of children that are being deleted: a deleted folio is
   * filed under nothing. Mentions of it stay, and read as broken links.
   */
  public async unfileTargets(
    childKind: LinkTargetKind,
    childIds: readonly string[],
  ): Promise<void> {
    const list = [...childIds];
    if (list.length === 0) return;
    await this.links.deleteMany({
      targetType: { eq: childKind },
      toId: { inArray: list },
      relation: { eq: "filed" },
    });
  }

  /**
   * Drop every outbound link from one source.
   *
   * ⚠️ This is what replaced `from_id`'s `ON DELETE CASCADE`, which went
   * when the column stopped being a foreign key. A delete handler that
   * forgets to call it leaves orphan rows, and nothing in the schema will
   * say so — the rows are simply never read again, and `findInbound` on a
   * recycled id would surface them. Called from `FolioController.delete`;
   * quest and epic delete must call it too.
   */
  public async deleteLinksFrom(source: {
    kind: LinkSourceKind;
    id: string | number;
  }): Promise<void> {
    await this.links.deleteMany({
      fromType: { eq: source.kind },
      fromId: { eq: String(source.id) },
    });
  }

  /**
   * Delete the outbound links of many sources of one kind at once, in
   * batches: what a directory delete cascades away (#Q2550). `from_id` is
   * no foreign key, so nothing else clears them.
   */
  public async deleteLinksFromMany(
    kind: LinkSourceKind,
    ids: readonly (string | number)[],
  ): Promise<void> {
    const list = ids.map(String);
    if (list.length === 0) return;
    await this.links.deleteMany({
      fromType: { eq: kind },
      fromId: { inArray: list },
    });
  }

  /**
   * Outbound links: what this source points TO (parsed from its content).
   */
  public async findOutbound(source: {
    kind: LinkSourceKind;
    id: string | number;
  }): Promise<FolioLink[]> {
    return this.links.findMany({
      where: {
        fromType: { eq: source.kind },
        fromId: { eq: String(source.id) },
      },
    });
  }

  /**
   * The folio-to-folio links among some folios (#Q4262): the edges of a
   * project's folio graph, both ends in `ids`, one per ordered pair, no
   * self-link. Read in bounded batches of sources.
   */
  public async folioLinksAmong(
    ids: string[],
  ): Promise<Array<{ fromId: string; toId: string }>> {
    const inSet = new Set(ids);
    if (ids.length === 0) return [];
    const rows = await this.links.findMany({
      where: {
        fromType: { eq: "folio" },
        targetType: { eq: "folio" },
        fromId: { inArray: ids },
      },
      columns: ["fromId", "toId"],
    });
    const seen = new Set<string>();
    const edges: Array<{ fromId: string; toId: string }> = [];
    for (const row of rows) {
      const key = `${row.fromId}>${row.toId}`;
      if (row.fromId === row.toId || !inSet.has(row.toId) || seen.has(key)) {
        continue;
      }
      seen.add(key);
      edges.push({ fromId: row.fromId, toId: row.toId });
    }
    return edges;
  }

  /**
   * Inbound links: everything that points TO this folio, whatever kind of
   * element the reference lives in.
   *
   * Still filtered to `targetType: "folio"` — the id space is per-table, so
   * without it a folio whose UUID happens to equal a stringified quest id
   * would collect that quest's backlinks. (It cannot today, UUIDs and
   * integers do not collide, but the filter is what makes that a fact
   * about the query rather than about the id format.)
   */
  public async findInbound(toId: string): Promise<FolioLink[]> {
    return this.links.findMany({
      where: { toId: { eq: toId }, targetType: { eq: "folio" } },
    });
  }

  /**
   * The plain mentions of some targets of one kind (#E153): the rows a body
   * holds when it names `[[#A2]]`, not the mirror relations. `fromType`
   * narrows to one source kind (the quests mentioning a persona).
   */
  public async mentionsTo(
    targetType: LinkTargetKind,
    toIds: string[],
    fromType?: LinkSourceKind,
  ): Promise<FolioLink[]> {
    if (toIds.length === 0) return [];
    return await this.links.findMany({
      where: {
        targetType: { eq: targetType },
        toId: { inArray: toIds },
        relation: { isNull: true },
        ...(fromType ? { fromType: { eq: fromType } } : {}),
      },
    });
  }

  /**
   * Display refs of one kind's target ids, through the kind's own module:
   * what a links list shows. An id nothing answers to is absent, and so is
   * every id of a kind no registered module owns.
   */
  public async describe(
    kind: string,
    projectId: number,
    ids: readonly (string | number)[],
  ): Promise<ResourceRef[]> {
    return this.resources.describe(kind, projectId, ids.map(String));
  }
}
