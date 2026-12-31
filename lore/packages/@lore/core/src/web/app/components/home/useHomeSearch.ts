import { useAction, useClient } from "alepha/react";
import { useState } from "react";

import type { SearchController } from "../../../../api/controllers/SearchController.ts";
import type { ProjectOverviewResource } from "../../../../api/schemas/projectResourceSchema.ts";
import type { SearchHit } from "../../../../api/schemas/searchHitSchema.ts";

/**
 * One hit of `SearchController.search`, the row the ⌘K palette renders too.
 */
export interface HomeSearchHit {
  kind: SearchHit["kind"];
  id: string;
  shortId: number;
  title: string;
  tag?: string;
  description?: string;
  protected?: boolean;
  url?: string;
}

/**
 * The hits of one project, in the order the server ranked them.
 */
export interface HomeSearchGroup {
  project: ProjectOverviewResource;
  hits: HomeSearchHit[];
}

/**
 * Search every project the caller belongs to from Home.
 *
 * One call per query, whatever the number of projects (#Q6708):
 * `SearchController.searchAll` applies each project's own gates (membership,
 * rank, the capabilities it turned off) and answers at most `PER_PROJECT` hits
 * for each. A project that refuses, for a rank without `quest:read` or
 * `folio:read`, is simply not in the answer.
 */
export const useHomeSearch = (projects: ProjectOverviewResource[]) => {
  const searchApi = useClient<SearchController>();
  const [query, setQuery] = useState("");
  const [groups, setGroups] = useState<HomeSearchGroup[]>([]);

  const search = useAction<[string], void>(
    {
      handler: async (_ctx, q) => {
        const answer = await searchApi.searchAll({
          query: { q, limit: PER_PROJECT },
        });
        const hitsOf = new Map(
          answer.projects.map((it) => [it.projectId, it.hits]),
        );
        const needle = q.toLowerCase();
        const found = projects
          .map((project) => ({ project, hits: hitsOf.get(project.id) ?? [] }))
          .filter((group) => group.hits.length > 0);
        // Recency order, except that a project holding an exact or leading
        // title match comes first: that is what the reader was typing.
        const best = (group: HomeSearchGroup) =>
          Math.max(
            ...group.hits.map((hit) => {
              const title = hit.title.toLowerCase();
              if (title === needle) return 2;
              return title.startsWith(needle) ? 1 : 0;
            }),
          );
        setGroups(found.sort((a, b) => best(b) - best(a)));
      },
      debounce: 250,
      onError: () => {},
    },
    [projects, searchApi],
  );

  /**
   * Clearing the box clears the results at once, not a debounce later: stale
   * hits under an empty input read as results for a query nobody typed.
   */
  const update = (value: string) => {
    setQuery(value);
    if (!value.trim()) {
      search.cancel();
      setGroups([]);
      return;
    }
    void search.run(value.trim());
  };

  const needle = query.trim().toLowerCase();
  const projectMatches = needle
    ? projects.filter((project) => project.title.toLowerCase().includes(needle))
    : [];

  return {
    query,
    update,
    groups,
    projectMatches,
    loading: search.loading,
  };
};

/**
 * Hits one project may contribute to a query.
 */
const PER_PROJECT = 5;
