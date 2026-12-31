import { $inject, z } from "alepha";
import { organizationMembers } from "alepha/api/organizations";
import { $repository } from "alepha/orm";
import { $secure, type UserAccountToken } from "alepha/security";
import { $action } from "alepha/server";

import { coreRelations } from "../relations/coreRelations.ts";
import type { CapabilityKey } from "../schemas/capabilityKeySchema.ts";
import { searchAllResourceSchema } from "../schemas/searchAllResourceSchema.ts";
import { searchHitSchema } from "../schemas/searchHitSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ProjectPermissions } from "../security/ProjectPermissions.ts";
import { ProjectReaderPermissions } from "../services/ProjectReaderPermissions.ts";
import { ProjectSearchService } from "../services/ProjectSearchService.ts";
import { ProjectSecurityService } from "../services/ProjectSecurityService.ts";

/**
 * Project-wide search across every surface at once — what the ⌘K palette
 * runs, and the answer to "find anything called X".
 *
 * Exists as its own action rather than the palette calling `getQuests`
 * and `searchFolio` side by side, for three reasons that survived
 * measuring:
 *
 * - **Shape.** Those two return incompatible rows (`{content,page}` of
 *   full quest resources vs `entries` with `name`), and reconciling them
 *   is business logic that was living in a React component.
 * - **Size.** `getQuests` returns the whole quest — description, tags,
 *   dates, source — and `searchFolio` adds `updatedAt`/`size`/`summary`.
 *   A palette row needs four fields.
 * - **Ranking.** Separate calls can only produce fixed per-type groups.
 *   Ranked together, an exact title match beats a body match no matter
 *   which table it came from — see `orderSearchHits`.
 *
 * Round trips were NOT a reason: `BatchCollector` already coalesces
 * concurrent client calls into one `POST /api/_batch`.
 *
 * `searchAll` is the same search over every project of the caller, for Home:
 * both run `ProjectSearchService`, so a project answers the same hits to both.
 *
 * It reads no module's table: every kind it finds is a search source a
 * module registered on the `ResourceRegistry` (#E75, #Q2610), so a kind no
 * module registers is simply never found. Ranking stays here and applies to
 * every source alike.
 */
export class SearchController {
  /**
   * What a search asks of the reader in a project, whichever kinds answer.
   */
  protected static readonly REQUIRES = ["quest:read", "folio:read"];

  protected readonly searching = $inject(ProjectSearchService);
  protected readonly readers = $inject(ProjectReaderPermissions);
  protected readonly usersWith = $repository(coreRelations, "users");
  protected readonly members = $repository(organizationMembers);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly permissions = $inject(ProjectPermissions);

  search = $action({
    method: "GET",
    use: [
      $ownsProject({
        requires: SearchController.REQUIRES,
        param: "projectId",
      }),
    ],
    path: "/projects/:projectId/search",
    description:
      "Search quests, folios and directories in one project by name, and every kind by its number.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        q: z.string().min(1),
        limit: z.integer().min(1).max(50).optional(),
      }),
      response: z.object({ hits: z.array(searchHitSchema) }),
    },
    handler: async ({ params, query, user }) => {
      const { projectId } = params;
      const found = await this.searching.search({
        q: query.q,
        limit: query.limit ?? 12,
        projects: [
          {
            id: projectId,
            // The read is the same memoised, 30s-cached one every gate on
            // this request already paid for.
            capabilities: await this.security.capabilitiesOf(projectId),
            granted: () => this.grantedIn(projectId, user),
          },
        ],
      });
      return { hits: found.get(projectId) ?? [] };
    },
  });

  searchAll = $action({
    method: "GET",
    // What `search` requires of a role and of a credential's scope. The rank
    // half is answered project by project below.
    use: [$secure({ permissions: SearchController.REQUIRES })],
    path: "/search",
    description:
      "Search every project you belong to at once, a few hits per project, the way each project's own search answers.",
    schema: {
      query: z.object({
        q: z.string().min(1),
        limit: z.integer().min(1).max(10).optional(),
      }),
      response: searchAllResourceSchema,
    },
    /**
     * A number of statements that does not grow with the projects (#Q6708):
     * the memberships, the ranks, the capabilities, then one search per kind.
     *
     * ⚠️ **No wider than `search`.** A project whose rank lacks `quest:read`
     * or `folio:read` is left out whole, where `search` refuses it, and the
     * others still answer.
     */
    handler: async ({ query, user }) => {
      const me = await this.usersWith.findById(user.id, {
        include: { projects: true },
      });
      const projects = me?.projects ?? [];
      if (projects.length === 0) return { projects: [] };

      const [held, capabilities] = await Promise.all([
        this.readers.of(user, projects),
        this.security.capabilitiesOfMany(projects.map((it) => it.id)),
      ]);
      const readable = projects.filter((project) =>
        SearchController.REQUIRES.every((permission) =>
          this.readers.grants(held.get(project.id) ?? [], permission),
        ),
      );
      const found = await this.searching.search({
        q: query.q,
        limit: query.limit ?? 5,
        projects: readable.map((project) => {
          const enabled = capabilities.get(project.id) ?? {};
          return {
            id: project.id,
            capabilities: enabled,
            granted: async () =>
              new Set(
                this.permissions.narrowed(
                  user,
                  held.get(project.id) ?? [],
                  Object.keys(enabled) as CapabilityKey[],
                ),
              ),
          };
        }),
      });
      return {
        projects: [...found]
          .filter(([, hits]) => hits.length > 0)
          .map(([projectId, hits]) => ({ projectId, hits })),
      };
    },
  });

  /**
   * The caller's effective permissions in this project, for the kinds the
   * action's own gate does not cover.
   *
   * Through `ProjectPermissions`, the one place effective access (role AND
   * rank AND capability) is computed, so the palette cannot disagree with
   * the page it would open. The rank definitions and capability rows it
   * reads are memoised for the request; the membership row is one query.
   */
  protected async grantedIn(
    projectId: number,
    user: UserAccountToken,
  ): Promise<Set<string>> {
    const member = await this.members.findOne({
      where: {
        organizationId: {
          eq: await this.security.organizationIdOf(projectId),
        },
        userId: { eq: user.id },
      },
    });
    const { permissions } = await this.permissions.of(projectId, user, member);
    return new Set(permissions);
  }
}
