import { $inject, type Infer } from "alepha";

import {
  type ResourceKind,
  ResourceRegistry,
} from "../resources/ResourceRegistry.ts";
import { CapabilityRegistry } from "../schemas/CapabilityRegistry.ts";
import type { SearchHit, searchHitSchema } from "../schemas/searchHitSchema.ts";
import { orderSearchHits } from "../searchRanking.ts";
import type { ProjectCapabilitySet } from "./ProjectSecurityService.ts";

/**
 * The search behind the ⌘K palette (one project) and Home (every project of
 * the caller): one implementation, so the two cannot disagree about what a
 * project answers (#Q6708).
 *
 * The caller has passed each project's gate already: it hands over only the
 * projects whose `quest:read` and `folio:read` are held. What is decided here,
 * project by project, is the kind: whether its capability is on, and whether
 * a number-only kind may be read.
 *
 * Each kind is asked ONCE for all the projects that offer it, so the number of
 * statements depends on the kinds and never on the projects.
 */
export class ProjectSearchService {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly registry = $inject(CapabilityRegistry);

  /**
   * The ranked hits of each project, at most `limit` each. A project with
   * none has an empty list.
   */
  public async search(
    query: ProjectSearchQuery,
  ): Promise<Map<number, SearchHit[]>> {
    const raw = query.q.trim();
    const needle = raw.toLowerCase();

    // `#42` (or a bare `42`) means "the thing with that shortId", and
    // quests, folios and directories all carry one: it is the addressing
    // form of `/quests/:shortId`, `/folios/:shortId` and `/folios/d/:shortId`.
    // The lookup used to reach quests only, so `44` typed while reading
    // folio #44 returned quest #44 and two folios whose BODY contained
    // "44", and never the folio itself (quest #1676).
    //
    // Added to each table's text search rather than replacing it: the
    // body matches are not wrong, only less likely, so they stay
    // underneath. `orderSearchHits` pins the exact hits above them.
    //
    // The typed form (epic #32), `#Q42` or `#F42`, names the kind as well
    // and restricts the id match to that one table: it is the very
    // ambiguity the palette used to show, taken on the way in. The untyped
    // `#42` and `42` keep reaching every table, so nobody is made to type
    // the letter to search.
    //
    // Epics, releases and feedback answer an id query ONLY (#Q2228):
    // `#E52`, `#R3`, `#P12`, or a bare number reaching all six kinds. They
    // are not matched by title, which is what the report asked for and
    // keeps twelve palette rows from filling with three more kinds of
    // near-miss. Whether they should also match by title is the owner's
    // call, left open on the quest.
    const typed = this.resources.parseReference(raw);
    const idMatch = typed ? undefined : raw.match(/^#?(\d+)$/);
    const untypedId = idMatch ? Number.parseInt(idMatch[1], 10) : undefined;
    const idFor = (kind: string) =>
      typed ? (typed.kind === kind ? typed.number : undefined) : untypedId;

    // Every registered source at least one project indexes. A number-only
    // kind (epics, releases, feedback) runs only when a number was typed.
    const found = await Promise.all(
      this.resources.all().map(async (kind) => {
        if (!kind.search) return [];
        const number = idFor(kind.kind);
        if (kind.search.numberOnly && number === undefined) return [];
        const projectIds = await this.projectsOffering(kind, query);
        if (projectIds.length === 0) return [];
        return kind.search.find({
          projectIds,
          raw,
          needle,
          number,
          limit: query.limit,
        });
      }),
    );

    const byProject = new Map<number, SearchHit[]>(
      query.projects.map((project) => [project.id, []]),
    );
    for (const { projectId, ...hit } of found.flat()) {
      byProject.get(projectId)?.push(hit);
    }
    const id = typed?.number ?? untypedId;
    for (const [projectId, hits] of byProject) {
      byProject.set(projectId, orderSearchHits(hits, needle, id, query.limit));
    }
    return byProject;
  }

  /**
   * The projects this kind may answer for.
   *
   * ⚠️ **The palette is Core; the tables it reaches into are not.** A
   * Remember-only project must never answer with a quest: disabling hides, so
   * the rows are still there and a search that found them would be the one
   * surface still offering a way into a capability the project turned off.
   * Option-aware since #Q2228: an epic or a release is offered only while its
   * Work option is on, like its sidebar entry and its feed rows.
   *
   * ⚠️ Each number-only kind is filtered by its OWN read permission, and none
   * of them is in the action's `requires`: a rank without `feedback:read` must
   * still get quests and folios, not lose the whole search.
   */
  protected async projectsOffering(
    kind: ResourceKind,
    query: ProjectSearchQuery,
  ): Promise<number[]> {
    const offering: number[] = [];
    for (const project of query.projects) {
      if (
        !this.registry.isSearchKindEnabled(
          kind.kind as SearchKind,
          project.capabilities,
        )
      ) {
        continue;
      }
      if (kind.search?.numberOnly) {
        const granted = await project.granted();
        const allowed = kind.canRead
          ? await kind.canRead(project.id, (it) => granted.has(it))
          : granted.has(kind.permission);
        if (!allowed) continue;
      }
      offering.push(project.id);
    }
    return offering;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface ProjectSearchQuery {
  /**
   * The query as typed.
   */
  q: string;
  /**
   * Hits per project.
   */
  limit: number;
  projects: ProjectSearchScope[];
}

/**
 * One project the caller may search.
 */
export interface ProjectSearchScope {
  id: number;
  capabilities: ProjectCapabilitySet;
  /**
   * What the caller effectively holds in it. Asked only when a number-only
   * kind would run, since nothing else needs it.
   */
  granted: () => Promise<ReadonlySet<string>>;
}

/**
 * A kind the palette searches, as the hit schema names it.
 */
type SearchKind = Infer<typeof searchHitSchema>["kind"];
