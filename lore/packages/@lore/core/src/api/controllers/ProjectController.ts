import { $inject, Alepha, z } from "alepha";
import { AuditService } from "alepha/api/audits";
import { files } from "alepha/api/files";
import {
  MemberService as OrganizationMemberService,
  type OrganizationMember,
  organizationMembers,
  organizations,
  RankService,
} from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, db, pageQuerySchema } from "alepha/orm";
import {
  $secure,
  OwnedResourceProvider,
  ResourceGateMemoProvider,
  SecurityProvider,
  type UserAccountToken,
} from "alepha/security";
import {
  $action,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  okSchema,
} from "alepha/server";
import { $etag } from "alepha/server/etag";

// The helper the UI labels a user with, so an actor reads identically in an
// activity feed and on the quest page. Precedent for reaching across:
// `FolioAttachmentService` imports `folioAssetPath` from the same tree. Pure
// function, no imports of its own.
import { displayName } from "../../web/app/services/displayName.ts";
import { type Project, projects } from "../entities/projects.ts";
import type { User } from "../entities/users.ts";
import { coreRelations } from "../relations/coreRelations.ts";
import { assignedWorkItemSchema } from "../schemas/assignedWorkItemSchema.ts";
import { capabilityKeySchema } from "../schemas/capabilityKeySchema.ts";
import { CapabilityRegistry } from "../schemas/CapabilityRegistry.ts";
import { JOB_MERGE_POLICIES } from "../schemas/jobMergePolicy.ts";
import { kanbanColumnConfigSchema } from "../schemas/kanbanColumnSchema.ts";
import { paletteColorSchema } from "../schemas/paletteColorSchema.ts";
import { projectActivityRowSchema } from "../schemas/projectActivityRowSchema.ts";
import { projectNameAvailabilitySchema } from "../schemas/projectNameAvailabilitySchema.ts";
import { projectRepositoryUrlSchema } from "../schemas/projectRepositoryUrlSchema.ts";
import {
  projectOverviewResourceSchema,
  projectResourceSchema,
} from "../schemas/projectResourceSchema.ts";
import { ProjectSlugService } from "../schemas/ProjectSlugService.ts";
import { projectTitleSchema } from "../schemas/projectTitleSchema.ts";
import {
  type ProjectUserResource,
  projectUserSchema,
} from "../schemas/projectUserSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { LoreActivityPermissions } from "../security/LoreActivityPermissions.ts";
import { ProjectPermissions } from "../security/ProjectPermissions.ts";
import { AssignedWorkRegistry } from "../services/AssignedWorkRegistry.ts";
import { CoreBuckets } from "../services/CoreBuckets.ts";
import { DefaultRankService } from "../services/DefaultRankService.ts";
import { LoreAudits } from "../services/LoreAudits.ts";
import { MentionEvents } from "../services/MentionEvents.ts";
import { ProjectArchiveGuard } from "../services/ProjectArchiveGuard.ts";
import { ProjectCapabilityHooks } from "../services/ProjectCapabilityHooks.ts";
import { ProjectCountRegistry } from "../services/ProjectCountRegistry.ts";
import { ProjectDeletionService } from "../services/ProjectDeletionService.ts";
import { ProjectLimits } from "../services/ProjectLimits.ts";
import { ProjectReaderPermissions } from "../services/ProjectReaderPermissions.ts";
import { ProjectRecencyService } from "../services/ProjectRecencyService.ts";
import { ProjectRepositoryService } from "../services/ProjectRepositoryService.ts";
import { ProjectResourceMapper } from "../services/ProjectResourceMapper.ts";
import { ProjectSecurityService } from "../services/ProjectSecurityService.ts";
import { UserDockService } from "../services/UserDockService.ts";

export class ProjectController {
  /**
   * The audit `type` the Activity feed asks for when every kind the caller
   * wanted belongs to a capability that is off.
   *
   * A value nothing declares, so it matches nothing. Needed because
   * `AuditService.find` drops blank entries from its comma-separated list,
   * which would turn "show me nothing" into "show me everything" - the exact
   * inversion a filter must never make.
   */
  protected static readonly NO_ACTIVITY_KIND = "__disabled__";

  log = $logger();
  alepha = $inject(Alepha);
  projectDeletion = $inject(ProjectDeletionService);
  projects = $repository(projects);
  organizations = $repository(organizations);
  organizationMembers = $repository(organizationMembers);
  memberService = $inject(OrganizationMemberService);
  mentionEvents = $inject(MentionEvents);
  /**
   * Relation-aware views of the two tables above, for the reads that used to
   * fetch one and then look up the other. Same tables, same rows — `include`
   * is the only thing they add.
   */
  projectsWith = $repository(coreRelations, "projects");
  membersWith = $repository(coreRelations, "organizationMembers");
  usersWith = $repository(coreRelations, "users");
  users = $repository(users);
  fileRepo = $repository(files);
  owned = $inject(OwnedResourceProvider);

  /**
   * Project-member gate: the project creator, or any user holding a
   * membership in it. Only an identity built unrestricted (the system user)
   * bypasses both; an instance admin does not (#Q4538).
   *
   * These two used to build `$owns` by hand, which meant this file restated
   * `owner: "createdBy"`, the `members` join and both denial messages - the
   * one rule this application has, written a second time. They go through
   * {@link $ownsProject} like every other gate now, so a change to the rule
   * cannot reach fifteen call sites and miss these seven. The only thing that
   * varies is the param name: here the project is `:id`, elsewhere
   * `:projectId`.
   */
  protected ownsProject = (requires: string | string[]) =>
    $ownsProject({ requires, param: "id" });

  /**
   * The act that is the owner's alone.
   *
   * Identical to {@link ownsProject} now, and kept as a separate name because
   * what makes it owner-only is the PERMISSION rather than the gate:
   * `project:delete` ends the project, so it is on Lore's never-grantable
   * list and only the `owner` built-in's `*` reaches it (#Q3736).
   */
  protected ownsAsOwner = (requires: string | string[]) =>
    $ownsProject({ requires, param: "id", whenArchived: "allow" });
  projectMapper = $inject(ProjectResourceMapper);
  limits = $inject(ProjectLimits);
  slugs = $inject(ProjectSlugService);
  projectSecurity = $inject(ProjectSecurityService);
  protected readonly capabilityRegistry = $inject(CapabilityRegistry);
  audits = $inject(LoreAudits);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly dock = $inject(UserDockService);
  auditService = $inject(AuditService);
  counts = $inject(ProjectCountRegistry);
  assignedWork = $inject(AssignedWorkRegistry);
  gateMemo = $inject(ResourceGateMemoProvider);
  recency = $inject(ProjectRecencyService);
  projectPermissions = $inject(ProjectPermissions);
  ranks = $inject(RankService);
  defaultRanks = $inject(DefaultRankService);
  capabilityHooks = $inject(ProjectCapabilityHooks);
  protected readonly readers = $inject(ProjectReaderPermissions);
  protected readonly security = $inject(SecurityProvider);

  /**
   * Reserve-and-collision gate for a project slug.
   *
   * Lives here rather than on {@link ProjectSlugService} because it needs the
   * `projects` repository, and that service stays dependency-free so the
   * browser can construct it for the settings page's rename check.
   *
   * `exceptProjectId` lets a rename re-assert its own current slug without
   * colliding with itself.
   *
   * ⚠️ `findOne` filters soft-deleted rows out, so a deleted project's slug is
   * invisible here while the UNIQUE index still enforces it. That would turn a
   * reuse into a constraint violation (a 500) instead of this clean 409 — which
   * is why {@link ProjectDeletionService.deleteProject} clears the slug rather
   * than leaving it on the tombstone.
   */
  protected async assertSlugAvailable(
    slug: string,
    exceptProjectId?: number,
  ): Promise<void> {
    const status = await this.slugAvailability(slug, exceptProjectId);
    if (status === "reserved") {
      throw new BadRequestError(`The name "${slug}" is reserved`);
    }
    if (status === "taken") {
      throw new ConflictError("That name is already taken");
    }
  }

  /**
   * The one answer to "can this slug be claimed", shared by the gate above
   * and {@link checkProjectName}, so the wizard's tick and the create call
   * are the same question asked twice rather than two rules that can drift.
   */
  protected async slugAvailability(
    slug: string,
    exceptProjectId?: number,
  ): Promise<"available" | "taken" | "reserved"> {
    if (this.slugs.isReserved(slug)) {
      return "reserved";
    }

    const existing = await this.projects.findOne({
      where: { slug: { eq: slug } },
    });

    if (existing && existing.id !== exceptProjectId) {
      return "taken";
    }

    return "available";
  }

  /**
   * Whether a title is free, asked by the creation wizard as the name is
   * typed so Next can refuse a taken name on step 1 instead of at submit.
   *
   * Reveals nothing `createProject` does not: a taken slug is already a 409
   * there, to the same callers, under the same permission. The title is not
   * validated against `projectTitleSchema` here, because the field asks while
   * it is still being typed; the form's own schema owns that refusal.
   */
  checkProjectName = $action({
    use: [$secure({ permissions: ["project:create"] })],
    method: "GET",
    path: "/project-name-availability",
    schema: {
      query: z.object({
        title: z.text(),
      }),
      response: projectNameAvailabilitySchema,
    },
    handler: async ({ query }) => {
      const slug = this.slugs.slugify(query.title);
      if (!slug) {
        return { slug, available: true };
      }
      const status = await this.slugAvailability(slug);
      return status === "available"
        ? { slug, available: true }
        : { slug, available: false, reason: status };
    },
  });

  /**
   * The bucket, declared on `CoreBuckets` so that this controller holds no boot
   * primitive and stays pure (#Q3404): a `$storage` is looked up by name on
   * every upload, so it must exist at boot.
   */
  protected readonly buckets = $inject(CoreBuckets);

  public get iconBucket() {
    return this.buckets.projectIcons;
  }

  /**
   * Creates the organization, the project, its owner and its capabilities.
   *
   * ⚠️ **No transaction.** Lore runs on D1, which has none, so every
   * refusal a caller can trigger (an unknown capability option, a duplicate
   * key) is decided before the first write, and each write that can still
   * fail afterwards (the fallback slug, the owner, the capability rows)
   * compensates by hand: it deletes the project and the organization and
   * rethrows. Only an infrastructure failure reaches a compensation now.
   */
  createProject = $action({
    method: "POST",
    path: "/createProject",
    use: [$secure({ permissions: ["project:create"] })],
    schema: {
      body: projects.insertSchema.pick({ title: true, icon: true }).extend({
        /**
         * Tighter than the entity's own `title`, and deliberately only on the
         * way in: the title derives the URL slug, so it is constrained to what
         * can produce one. The entity column stays permissive because its
         * schema also decodes rows on READ.
         */
        title: projectTitleSchema,
        /**
         * The capabilities this project starts with, as the wizard's second
         * step collected them, each with the options its third step set.
         *
         * ⚠️ **Replaces `features`, which is gone from this body.** A key
         * here is the closed enum, and an unknown OPTION is refused rather
         * than dropped - `features` was `.partial()`, so a mistyped key has
         * been silently accepted for as long as this endpoint has existed,
         * and its own comment said so.
         *
         * ⚠️ **Omitted means the wizard's own default set** - Work and
         * Knowledge, each with the options the wizard preselects. An explicit
         * `[]` is how a caller asks for
         * a project with nothing turned on, which stays a legal state.
         *
         * Omitted meaning NONE was the other reading, and it is worse in the
         * one way that matters: a client that forgets the field gets a project
         * with no surfaces, and nothing on the way in says so. The wizard
         * always sends the field, so this default only ever serves a caller
         * who did not think about it - and for that caller, "what the wizard
         * would have made" is the answer they meant.
         *
         * The at-least-one rule lives in the wizard, because a wizard is
         * asking a question and "none" is not an answer to it; nothing else in
         * the system needs a floor.
         *
         * A key listed twice is refused here (400), not deduplicated: two
         * entries with different options leave the caller's intent
         * ambiguous.
         */
        capabilities: z
          .array(
            z.object({
              key: capabilityKeySchema,
              options: z.record(z.text(), z.boolean()).optional(),
            }),
          )
          .refine(
            (list) => new Set(list.map((it) => it.key)).size === list.length,
            {
              message: "Each capability may be listed only once.",
            },
          )
          .optional(),
      }),
      response: projectResourceSchema.extend({
        /**
         * Whether the project landed on the creator's dock (#E139). `false`
         * when the dock was already full: the project exists all the same,
         * and the client says so with a link to manage pins.
         */
        pinned: z.boolean(),
      }),
    },
    handler: async ({ body, user }) => {
      const maxProjectsPerUser = await this.limits.maxProjectsPerUser();
      // ⚠️ Through `ownedProjectIds`, which is also what the Home overview
      // reads. It used to count owner membership rows here with no join, and
      // the comment that stood in this place claimed that was equivalent to
      // counting live projects because `ProjectDeletionService` hard-deletes
      // the membership rows.
      //
      // **That claim was false in production** (feedback #P2133). The delete
      // is two statements and D1 has no transaction, so seven soft-deleted
      // projects still carried an owner row - and their owner, with 8 live
      // projects against a limit of 10, was told on the Home page that they
      // could create and refused here at submit, because this count said 15.
      // Migration `20260907064420_smart_spot` made it permanent: its UPDATE
      // half stamps `rank = 'owner'` with no `deleted_at IS NULL`, where the
      // INSERT half below it filters correctly.
      //
      // One helper, called by both, is the fix - not a second `WHERE` here.
      // Two counts that must agree and are written twice is what produced
      // this.
      const owned = await this.projectSecurity.ownedProjectIds(user.id);

      if (owned.size >= maxProjectsPerUser) {
        throw new ForbiddenError(
          `You have reached the maximum number of projects allowed (${maxProjectsPerUser}).`,
        );
      }

      if (body.icon) {
        await this.assertIconBelongsToUser(body.icon, user);
      }

      const slug = this.slugs.slugify(body.title);
      if (slug) {
        await this.assertSlugAvailable(slug);
      }

      const { capabilities: requested, ...columns } = body;
      const capabilities = requested ?? this.capabilityRegistry.defaultSet();
      // Every option checked before the first write: an unknown one used to
      // throw inside the insert loop, after the organization, the project
      // and the owner existed, and on D1 nothing rolled them back.
      for (const capability of capabilities) {
        const unknown = this.capabilityRegistry.unknownOptionsOf(
          capability.key,
          capability.options,
        );
        if (unknown.length > 0) {
          // A refusal naming the key, never the ZodError's 500 (#Q4194).
          throw new BadRequestError(
            `capabilities: unknown option ${unknown.map((it) => `"${it}"`).join(", ")} for ${capability.key}`,
          );
        }
      }
      const capabilityRows = capabilities.map((capability) => ({
        key: capability.key,
        options: this.capabilityRegistry.strictOptionsOf(
          capability.key,
          capability.options,
        ),
      }));

      const organization = await this.organizations.create({
        name: body.title,
      });

      let project: Project | undefined;
      try {
        project = await this.projects.create({
          ...columns,
          slug: slug || undefined,
          createdBy: user.id,
          organizationId: organization.id,
        });

        // A title that transliterates to nothing (e.g. "日本語") has no slug
        // until the row has an id, so this is the one path that writes the slug
        // twice. It cannot collide: `isReserved` keeps the `project-<n>`
        // namespace out of user hands.
        if (!project.slug) {
          project.slug = this.slugs.fallbackSlug(project.id);
          await this.projects.save(project);
        }
      } catch (error) {
        if (project) {
          await this.projectDeletion.deleteProject(project.id, { force: true });
        }
        await this.organizations.deleteById(organization.id);
        throw error;
      }

      // The writes whose failure must leave nothing behind. Each one
      // compensates by hand: there is no transaction to roll back.
      // `deleteProject` and not a bare `deleteById`: it also frees the slug,
      // which a soft-deleted row would otherwise hold hostage against the
      // retry the rethrow asks the caller to make, and it removes the owner
      // row. A failed brand-new project has no history worth retaining, so
      // force removes its tombstone before the restricted organization
      // delete.
      const projectId = project.id;
      let rows;
      try {
        await this.memberService.addOwner(organization.id, user.id);
        // The owner's default mention row, in-app only (#Q4802).
        await this.mentionEvents.subscribe(projectId, user.id);
        rows = await this.projectSecurity.capabilities.createMany(
          capabilityRows.map((row) => ({ projectId, ...row })),
        );
      } catch (error) {
        await this.projectDeletion.deleteProject(project.id, { force: true });
        await this.organizations.deleteById(organization.id);
        this.log.error(
          "createProject: owner or capability write failed, project removed by hand",
          {
            projectId: project.id,
            userId: user.id,
            error,
          },
        );
        throw error;
      }

      // The default ranks, Admin and Viewer, beside the `owner` and `member`
      // built-ins (#Q3661, reversing #Q2511). AFTER the capability rows: a
      // preset is a function of the enabled capability set, and seeded any
      // earlier both would come out empty.
      //
      // Non-fatal, deliberately. A project whose seeding failed works on its
      // built-ins, and the nightly `DefaultRankJobs` sweep adds what is
      // missing; destroying a usable project over it would be the wrong trade.
      await this.defaultRanks.seed(projectId, user).catch((error: unknown) => {
        this.log.warn(
          "createProject: default ranks were not seeded; the nightly sweep will add them",
          { projectId, error },
        );
      });

      // What each module does once its capability is on (#E161): Chat's
      // `general` room. Best effort, after the ranks: a hook may read them.
      for (const row of rows) {
        await this.capabilityHooks.enabled(projectId, row.key, user.id);
      }

      await this.audits.project.logSuccess("create", {
        ...this.audits.actor(user),
        resourceType: "project",
        resourceId: String(project.id),
        description: project.title,
      });

      // After the owner row: a pin is refused for a non-member. Never fatal,
      // the project is made and a missing pin is a toast, not a failure.
      const pinned = await this.dock
        .pin(user.id, project.id)
        .then((outcome) => outcome.pinned)
        .catch((error: unknown) => {
          this.log.warn("createProject: could not pin the new project", {
            projectId: project.id,
            error,
          });
          return false;
        });

      return { ...this.projectMapper.toResource(project, rows), pinned };
    },
  });

  getMyProjects = $action({
    path: "/getMyProjects",
    method: "GET",
    use: [
      $secure({ permissions: ["project:read"] }),
      // `noCache`, not a freshness window: the viewer creates, renames and
      // leaves projects from the pages that read this list, and `max-age`
      // let the browser answer those reads from its own cache without
      // asking — so the user's own write stayed invisible for the length of
      // the window. `no-cache` still permits storage and still lets the
      // ETag reply 304, so revalidation costs a header round trip, not a
      // body. Reserve `maxAge` for what the viewer cannot mutate.
      $etag({
        control: { private: true, noCache: true },
      }),
    ],
    description: "Get all projects for the authenticated user",
    schema: {
      query: pageQuerySchema,
      response: z.array(projectResourceSchema),
    },
    handler: async ({ user, query }) => {
      const size = query.size ?? 10;
      const page = query.page ?? 0;

      // Paging in memory is the honest translation here: the previous query
      // paged a filter whose id list had already been read in full, so the
      // work was never bounded by page size to begin with. The per-user
      // ownership limit keeps the list small.
      return this.listProjectsOf(user.id, (all) =>
        all.slice(page * size, page * size + size),
      );
    },
  });

  /**
   * Every project the user is a member of, newest activity first, unpaged.
   *
   * ⚠️ What a server-side caller wanting the WHOLE list uses, never
   * `getMyProjects()`: that action takes `pageQuerySchema`, whose `size`
   * defaults to 10, so a call with no query silently answers the first page.
   * MCP's `project_list` and `project_name` lookup did exactly that until
   * #Q2689, and lost every project past the tenth.
   */
  public async listProjectsOf(
    userId: string,
    select: (all: Project[]) => Project[] = (all) => all,
  ) {
    // Membership is a many-to-many through `members`, so the two-step
    // fetch-ids-then-fetch-rows collapses into the relation itself.
    const me = await this.usersWith.findById(userId, {
      include: {
        projects: {
          orderBy: { column: "updatedAt", direction: "desc" },
        },
      },
    });

    const rows = select(me?.projects ?? []);
    // One query for the rows, never one per row: `inArray` over the ids the
    // list already holds, the same shape `countByProjectIds` uses on the
    // Home overview below.
    const byProject = await this.projectSecurity.capabilityRowsForProjects(
      rows.map((it) => it.id),
    );

    return rows.map((it) =>
      this.projectMapper.toResource(it, byProject.get(it.id) ?? []),
    );
  }

  /**
   * One-shot Home page bootstrap: every project the user is a member of
   * (no cap — the per-user ownership limit keeps the list bounded), plus
   * the quota state needed to gate the "Create project" CTA.
   */
  getHomeOverview = $action({
    path: "/getHomeOverview",
    method: "GET",
    use: [$secure({ permissions: ["project:read"] })],
    schema: {
      response: z.object({
        projects: z.array(projectOverviewResourceSchema),
        totalCount: z.integer(),
        ownedCount: z.integer(),
        maxProjects: z.integer(),
        canCreate: z.boolean(),
        /**
         * Why `canCreate` is false (#Q4775): `permission` when the caller's
         * roles do not hold `project:create`, `limit` when they do
         * and own `maxProjects` already. Absent when `canCreate` is true.
         * The web hides the create entry on `permission` and disables it,
         * with the limit message, on `limit`.
         */
        createRefusal: z.enum(["permission", "limit"]).optional(),
        /**
         * The caller's dock (#E139): the pinned project ids, in order. Here
         * so the rail is right on the first paint with no request of its
         * own; the browser keeps it in `userDockAtom`, which is personal and
         * so never part of a shared, cached page.
         */
        dock: z.array(z.integer()),
      }),
    },
    handler: async ({ user }) => {
      const maxProjectsPerUser = await this.limits.maxProjectsPerUser();

      const me = await this.usersWith.findById(user.id, {
        include: {
          projects: {
            orderBy: { column: "updatedAt", direction: "desc" },
          },
        },
      });

      const result = me?.projects ?? [];

      // The Home page's "N areas" stat comes from the `areas` table, one
      // batched query rather than one per card.
      const projectIds = result.map((it) => it.id);
      const [
        areaCounts,
        openQuestCounts,
        capabilityRows,
        ownedIds,
        lastActivity,
      ] = await Promise.all([
        // Work's two numbers, each through the module that owns it
        // (`ProjectCountRegistry`, #E75 #Q2623): zero without Work.
        this.counts.count("areas", projectIds),
        this.counts.count("openQuests", projectIds),
        // Third batched read on the same id list. The Home cards, the create
        // menu and the sidebar all read the capability set, and one query per
        // card is N round trips on D1 for a list already in memory.
        this.projectSecurity.capabilityRowsForProjects(projectIds),
        // Fourth batched read on the same id list, and the one that answers
        // the Owner badge. Off `members.rank`, not `projects.createdBy`: the
        // creator column stopped being an authorization input in epic #E39,
        // and after an ownership transfer the two disagree.
        //
        // ⚠️ Short-circuited on an empty list: `inArray: []` THROWS rather
        // than matching nothing, and a brand-new account with no projects is
        // exactly the request that hits it.
        projectIds.length === 0
          ? Promise.resolve(new Set<number>())
          : this.projectSecurity.ownedProjectIds(user.id),
        // Fifth, and the one Home orders its list by: the same read
        // `getHomeBoard` makes, so the first frame and the board agree.
        // Short-circuited like the one above: an empty `VALUES` list is
        // not valid SQL.
        projectIds.length === 0
          ? Promise.resolve([])
          : this.recency.lastActivity(result),
      ]);
      const lastActivityAt = new Map(
        lastActivity.map((entry) => [entry.projectId, entry.at]),
      );

      // ⚠️ The badge read IS the quota read, and it is now literally the same
      // call `createProject` makes - `ownedProjectIds`. Deriving the count
      // here and counting membership rows there is what let the two disagree
      // by seven in production (feedback #P2133): this side filtered
      // soft-deleted projects and that side did not.
      const ownedCount = ownedIds.size;
      // The same check `$secure({ permissions: ["project:create"] })` makes
      // on `createProject`, so the overview never offers what it refuses.
      const createRefusal = !this.security.checkUserPermission(
        user,
        "project:create",
      ).isAuthorized
        ? ("permission" as const)
        : ownedCount >= maxProjectsPerUser
          ? ("limit" as const)
          : undefined;

      return {
        projects: result.map((it) => ({
          ...this.projectMapper.toResource(it, capabilityRows.get(it.id) ?? []),
          areaCount: areaCounts.get(it.id) ?? 0,
          openQuestCount: openQuestCounts.get(it.id) ?? 0,
          owner: ownedIds.has(it.id),
          lastActivityAt: lastActivityAt.get(it.id) ?? it.updatedAt,
        })),
        totalCount: result.length,
        ownedCount,
        maxProjects: maxProjectsPerUser,
        canCreate: createRefusal === undefined,
        ...(createRefusal ? { createRefusal } : {}),
        // After the reads above, not beside them: the first call seeds the
        // row, and the membership list it seeds from is already in hand.
        dock: await this.dock.read(user.id, result),
      };
    },
  });

  // -------------------------------------------------------------------------------------------------------------------

  getProjectUsers = $action({
    path: "/getProjectUsers/:id",
    method: "GET",
    use: [this.ownsProject("project:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: z.object({
        /**
         * Also say who a quest can be handed to (`assignable`), for the
         * assignee picker. Off by default: it reads the rank definitions,
         * which every other reader of this list does not need.
         */
        assignable: z.boolean().optional(),
        /**
         * Also name each member's rank (`rank`), for the people cards
         * (#Q3829). Off by default: two more reads that MCP and the other
         * internal readers of this list do not need.
         */
        ranks: z.boolean().optional(),
      }),
      response: z.array(projectUserSchema),
    },
    handler: async ({ params, query, user }) => {
      // Independent reads, side by side (#E196): `project_info` lists the
      // members, and each sequential read there is a trip.
      const [members, full, rankOf, holders] = await Promise.all([
        this.membersOf(params.id),
        this.callerHolds(params.id, "member:read", user),
        query.ranks
          ? this.rankNamesOf(params.id)
          : (): string | undefined => undefined,
        // One read of the members and one of the rank definitions, cached:
        // who may be handed a quest (#Q3648).
        query.assignable
          ? this.projectSecurity
              .organizationIdOf(params.id)
              .then((organizationId) =>
                this.ranks.holdersOf(organizationId, "quest:update"),
              )
          : undefined,
      ]);
      const card = (member: (typeof members)[number]) => {
        const rank = rankOf(member.id);
        return {
          ...this.projectUser(member, full),
          ...(rank ? { rank } : {}),
        };
      };
      if (!holders) {
        return members.map(card);
      }
      const assignable = new Set(holders);
      return members.map((member) => ({
        ...card(member),
        assignable: assignable.has(member.id),
      }));
    },
  });

  /**
   * Each member's rank NAME in this project, by user id (#Q3829): the
   * membership rows and the rank definitions, two reads for the whole list.
   * A member with no stored rank holds `member`, as everywhere else.
   */
  protected async rankNamesOf(
    projectId: number,
  ): Promise<(userId: string) => string | undefined> {
    const organizationId =
      await this.projectSecurity.organizationIdOf(projectId);
    const [rows, ranks] = await Promise.all([
      this.organizationMembers.findMany({
        where: { organizationId: { eq: organizationId } },
        columns: ["userId", "rank"],
      }),
      this.ranks.ranksOf(organizationId),
    ]);
    const keyOf = new Map(
      rows.map((row) => [row.userId, row.rank ?? "member"]),
    );
    const nameOf = new Map(ranks.map((rank) => [rank.key, rank.name]));
    return (userId) => {
      const key = keyOf.get(userId);
      return key ? (nameOf.get(key) ?? key) : undefined;
    };
  }

  /**
   * A member as {@link getProjectUsers} returns them: the public card, plus
   * the email for a caller holding `member:read`.
   *
   * A custom rank without `member:read` reads the list as name and avatar
   * only. `username`
   * falls back to the email's local part, which is what `displayName` would
   * have shown, so the card still reads as the same person.
   */
  protected projectUser(
    member: { id: string } & ProjectUserResource,
    full: boolean,
  ): ProjectUserResource {
    const card: ProjectUserResource = {
      id: member.id,
      username:
        member.username ??
        (full ? undefined : member.email?.split("@")[0] || undefined),
      firstName: member.firstName,
      lastName: member.lastName,
      picture: member.picture,
    };
    return full ? { ...card, email: member.email } : card;
  }

  /**
   * Whether the caller's rank in this project grants `permission`, for a
   * route the floor already admitted them to.
   *
   * No caller (an internal read with no request user) holds nothing: the
   * safe answer is the narrow one.
   */
  protected async callerHolds(
    projectId: number,
    permission: string,
    user?: UserAccountToken,
  ): Promise<boolean> {
    if (!user) return false;
    return this.ranks.can(
      await this.projectSecurity.organizationIdOf(projectId),
      permission,
      user,
    );
  }

  /**
   * A project's members, gate already passed.
   */
  async membersOf(projectId: number) {
    // One statement: the membership hop through `members` is the
    // relation's business, not the handler's. No duplicates to guard
    // against — `members` is unique on (userId, projectId).
    const project = await this.projectsWith.findById(projectId, {
      include: { members: true },
    });

    return project?.members ?? [];
  }

  /**
   * The project's Activity table: every recorded write, newest first.
   *
   * ## One indexed table, not six range scans
   *
   * This used to be `ProjectActivityService`, which derived events at read
   * time by scanning `quests`, their comments, `feedback`,
   * `folio_revisions`, `epics` and `releases`, unioning them in JS and
   * clamping the window to 30 days. That shape could not sort, could not
   * paginate and could not filter server-side, which is why the page had a
   * window control instead of a table.
   *
   * It now reads `audits` scoped to this project. The entity carries four
   * partial composite indexes leading on `(scopeType, scopeId)` and ending on
   * `createdAt`, so this is an index seek followed by a backwards walk: a page
   * of 50 reads 50 rows, whichever filter is applied.
   *
   * ## The table starts empty, on purpose
   *
   * There is no backfill. Events before the cutover exist only on the entities
   * themselves, where they always did (a quest's history, a folio's
   * revisions). Reconstructing them would mean trusting a derivation that the
   * whole point of this change was to stop trusting.
   *
   * Member-gated like every other project read. Names are resolved here rather
   * than stored on the row, so the same display name shows in the feed and on
   * the quest page.
   */
  getProjectActivity = $action({
    method: "GET",
    use: [this.ownsProject("project:read")],
    path: "/projects/:id/activity",
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: pageQuerySchema.extend({
        /**
         * Who. An account id, from {@link getProjectUsers}.
         */
        userId: z.uuid().optional(),
        /**
         * The resource kind: quest, epic, release, folio, feedback, member,
         * sigil, project.
         */
        type: z.text().optional(),
        /**
         * The verb: create, update, complete, publish, ...
         */
        action: z.text().optional(),
        /**
         * The resource identity inside the project scope. Epic pages use the
         * per-project epic number, which is what their audit rows record.
         */
        resourceType: z.text().optional(),
        resourceId: z.text().optional(),
        /**
         * Exclusive lower bound on the stamp, for MCP's cursor. The page does
         * not use it - a table pages rather than windows.
         *
         * Exclusive, not inclusive: a caller passing back the `until` of its
         * previous call must not be handed that same event again.
         */
        after: z.datetime().optional(),
        /**
         * When, as a closed range of calendar DAYS.
         *
         * ⚠️ Mapped onto `AuditService.find`'s own `from` / `to` in the
         * handler rather than declared as a second pair here. Those two have
         * documented semantics on `auditQuerySchema` (`after` is an exclusive
         * cursor beside them), and two ways to say one thing in a public
         * query schema is a smell. The UI names a range; this endpoint
         * resolves it.
         */
        createdAt: z.dateRange().optional(),
      }),
      response: db.page(projectActivityRowSchema),
    },
    handler: async ({ params, query, user }) => {
      const reader = await this.readers.ofOne(user, this.owned.get<Project>());
      return this.activityPage(params.id, query, {
        reader,
        metadata: this.readers.grants(reader, "member:read"),
      });
    },
  });

  /**
   * The Activity table's read, gate already passed: the action above, and
   * the dashboard's activity tile (#Q2659), which must be narrowed to the
   * enabled capabilities and name actors exactly as the page does.
   */
  async activityPage(
    projectId: number,
    query: {
      page?: number;
      size?: number;
      sort?: string;
      userId?: string;
      type?: string;
      action?: string;
      resourceType?: string;
      resourceId?: string;
      after?: string;
      createdAt?: string[];
    },
    options: {
      /**
       * Whether rows carry their audit `metadata`. Off unless asked: the
       * metadata of a project-layer event names people (an invitee's
       * address, a rank moved from one member to another), so only a caller
       * holding `member:read` gets it. The description, the kind and the actor's display name are the
       * feed everyone reads.
       */
      metadata?: boolean;
      /**
       * The rank permissions of whoever reads the page (#Q3794): a row is
       * shown only when they hold the permission its kind names in
       * `LoreActivityPermissions`. The route's gate is `project:read`, the
       * floor, so this is what keeps a feedback title or an app name from a
       * rank that does not read them. Required, so a new caller cannot forget
       * it: `ProjectReaderPermissions` gives it.
       */
      reader: readonly string[];
    },
  ) {
    const window = this.activityWindow(query.createdAt);
    const page = await this.auditService.find({
      ...query,
      ...window,
      type: await this.activityTypes(projectId, query.type, options.reader),
      // Both halves, always: every project-layer index leads on the pair,
      // and a `scopeId` alone would fall off them onto a scan.
      scopeType: "project",
      scopeId: String(projectId),
    });

    // One lookup for the whole page, and only when something needs a name.
    const actorIds = new Set(
      page.content.map((row) => row.userId).filter(Boolean),
    );
    const people = actorIds.size ? await this.membersOf(projectId) : [];

    return {
      ...page,
      content: page.content.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        type: row.type,
        action: row.action,
        userId: row.userId,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        description: row.description,
        metadata: options.metadata ? row.metadata : undefined,
        // A coalesced burst and its span (#1872). Defaulted rather than
        // passed through, because rows written before the column existed
        // read as null and every consumer would need the same guard.
        eventCount: row.eventCount ?? 1,
        updatedAt: row.updatedAt,
        // Absent with no user (the system acted) and for an account the
        // project can no longer name: the page words each (#Q3828), and a
        // raw id was what a deleted account printed before.
        actor: (() => {
          const person = row.userId
            ? people.find((it) => it.id === row.userId)
            : undefined;
          return person ? displayName(person, row.userId) : undefined;
        })(),
      })),
    };
  }

  /**
   * What the Activity table's two dropdowns offer.
   *
   * Read from the `$audit` declarations rather than from the rows: a filter
   * built from `SELECT DISTINCT` can only offer what has already happened, so
   * a project's first week would show a dropdown that grows under the reader.
   * The declared set is stable and complete from the first day.
   *
   * The actor list is the project's members, which the page already fetches
   * for the avatar column, so it is deliberately not repeated here.
   */
  getProjectActivityFilters = $action({
    method: "GET",
    use: [this.ownsProject("project:read")],
    path: "/projects/:id/activity/filters",
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.object({
        types: z.array(z.text()),
        actions: z.array(z.text()),
        /**
         * Which action each type declares, so the "What" list can narrow to
         * the actions of the resource types picked beside it.
         */
        pairs: z.array(z.object({ type: z.text(), action: z.text() })),
      }),
    },
    handler: async ({ params, user }) => {
      const enabled = await this.projectSecurity.capabilitiesOf(params.id);
      const reader = await this.readers.ofOne(user, this.owned.get<Project>());
      // The same predicates the rows are narrowed with in
      // `enabledActivityKinds`, options and the reader's rank included, so
      // the dropdown never offers a kind the table hides.
      const pairs = this.audits
        .projectLayerActions()
        .filter(
          (pair) =>
            this.capabilityRegistry.isActivityKindEnabled(pair.type, enabled) &&
            LoreActivityPermissions.reads(reader, pair.type),
        );
      return {
        types: [...new Set(pairs.map((pair) => pair.type))].sort(),
        actions: [...new Set(pairs.map((pair) => pair.action))].sort(),
        pairs: pairs.map((pair) => ({ type: pair.type, action: pair.action })),
      };
    },
  });

  /**
   * A range of calendar days as the instant window `AuditService.find` takes.
   *
   * ⚠️ **Resolved in UTC, on purpose.** A reader filtering "8 Sep" arguably
   * means their local 8 Sep, but the server is not told their offset, and UTC
   * is what makes a shared link select the same rows for everyone. Recorded
   * as a choice rather than left to happen by accident; a per-request
   * timezone is a later addition, not a bug against this.
   *
   * The end is inclusive to the last millisecond of the day, which is what
   * makes a one-day range select that day rather than nothing.
   */
  protected activityWindow(range?: string[]): { from?: string; to?: string } {
    // `z.dateRange()` guarantees exactly two ends by the time a request
    // reaches a handler, but its INFERRED type is `string[]` - `.length(2)` is
    // a runtime check and TypeScript cannot read it. The guard is for the
    // compiler and for any caller reaching this outside a validated request.
    if (!range || range.length !== 2) return {};
    const [start, end] = range;
    return {
      from: `${start}T00:00:00.000Z`,
      to: `${end}T23:59:59.999Z`,
    };
  }

  /**
   * The audit `type` filter the Activity feed reads with.
   *
   * ⚠️ **The feed is Core; what it SHOWS is not.** A project that turns Work
   * off keeps every quest it had, and every audit row about them - disabling
   * hides and never deletes. So the rows of a capability that is off are
   * filtered out here rather than purged, and come back untouched when the
   * switch does.
   *
   * Returns `undefined` when nothing is disabled, which is the common case
   * and leaves the query exactly as it was: an unfiltered index seek, no
   * `type IN (…)` at all. `AuditService.find` takes a comma-separated list,
   * so the narrowed form is still one statement.
   *
   * The caller's own `type` wins where it is narrower, and is intersected
   * rather than replaced: a member asking for `quest` on a project without
   * Work gets nothing, which is the true answer, not every other kind.
   */
  protected async activityTypes(
    projectId: number,
    asked: string | undefined,
    reader: readonly string[],
  ): Promise<string | undefined> {
    const declared = [
      ...new Set(this.audits.projectLayerActions().map((pair) => pair.type)),
    ];
    // Narrowed twice: to the capabilities that are on, then to the kinds the
    // reader's rank reads (#Q3794). An owner holds every kind, so their
    // query stays the unfiltered index seek.
    const allowed = (
      await this.enabledActivityKinds(projectId, declared)
    ).filter((type) => LoreActivityPermissions.reads(reader, type));

    const wanted = asked
      ?.split(",")
      .map((value) => value.trim())
      .filter(Boolean);

    if (!wanted?.length) {
      if (allowed.length === declared.length) return undefined;
      // Nothing left to show: an empty string reads as "no filter"
      // downstream, so name a type nothing ever writes.
      return allowed.length
        ? allowed.join(",")
        : ProjectController.NO_ACTIVITY_KIND;
    }

    const kept = wanted.filter((type) => allowed.includes(type));
    // Every kind the caller asked for belongs to a capability that is off.
    // An empty string reads as "no filter" downstream - `AuditService` drops
    // blank entries - and would widen the answer to everything, so name a
    // type nothing ever writes.
    return kept.length ? kept.join(",") : ProjectController.NO_ACTIVITY_KIND;
  }

  /**
   * Which of `declared` this project's capabilities, and their options, allow.
   *
   * Core kinds are owned by nobody and always pass, which today is `member`
   * and `project` - a project with no capabilities at all still has members
   * and still gets renamed. A kind whose surface hangs off an option (Epic,
   * Release) also needs that option on: see
   * `CapabilityRegistry.isActivityKindEnabled`, which the filter dropdown
   * reads too.
   */
  protected async enabledActivityKinds(
    projectId: number,
    declared: string[],
  ): Promise<string[]> {
    const enabled = await this.projectSecurity.capabilitiesOf(projectId);
    return declared.filter((type) =>
      this.capabilityRegistry.isActivityKindEnabled(type, enabled),
    );
  }

  updateProjectById = $action({
    method: "POST",
    path: "/updateProjectById/:id",
    use: [this.ownsProject("project:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        title: projectTitleSchema.optional(),
        icon: z.uuid().nullable().optional(),
        // `features` is gone from this body. Capabilities are written by
        // `ProjectCapabilityController.setCapability`, one row at a time, and
        // dual-writing was rejected: a second source of truth for the length
        // of an epic is how the two come to disagree.
        preferredLanguage: z.string().max(8).nullable().optional(),
        // The repository a quest's commit shas link into (#Q4217). `null`
        // clears it, and the shas go back to being plain text.
        repositoryUrl: projectRepositoryUrlSchema.nullable().optional(),
        // Errors retention window in days (Quest #90). `null` clears the
        // override → the purge cron falls back to the global 30-day default.
        retentionDays: z.integer().min(1).max(3_650).nullable().optional(),
        // The coverage line on the Delivery tab. `null` clears it.
        coverageTarget: z.integer().min(0).max(100).nullable().optional(),
        // Server errors trusted on arrival (#Q4257). `null` clears it → on.
        trustServerErrors: z.boolean().nullable().optional(),
        // How a job's pull request lands (#Q4690). `null` clears it → lore.
        jobMergePolicy: z.enum(JOB_MERGE_POLICIES).nullable().optional(),
        // Colour token per quest tag. Sent whole, not merged: the settings
        // picker holds the full map, and a partial merge gives no way to
        // clear one tag's colour without inventing a "none" token.
        tagColors: z.record(z.text(), paletteColorSchema).nullable().optional(),
        // Per-column board settings, keyed by column name. Sent whole, not
        // merged: removing a key is how a column's setting is cleared, and
        // a server-side merge has no way to express that.
        kanbanColumnConfig: kanbanColumnConfigSchema.nullable().optional(),
      }),
      response: projectResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const project = this.owned.get<Project>();

      if (body.title) {
        // `projectTitleSchema` trims, so no `.trim()` here.
        project.title = body.title;

        // Renaming moves the project's URL. The old slug is freed rather than
        // kept as a redirect — deliberate, and the reason the settings page
        // gates the rename behind a confirm dialog naming both URLs.
        const slug = this.slugs.slugify(body.title);
        // An empty slug means the new title transliterates to nothing; keep
        // the id fallback rather than leaving the project unreachable.
        const nextSlug = slug || this.slugs.fallbackSlug(project.id);
        if (nextSlug !== project.slug) {
          await this.assertSlugAvailable(nextSlug, project.id);
          project.slug = nextSlug;
        }
      }

      if ("icon" in body) {
        if (body.icon == null) {
          project.icon = undefined;
        } else {
          await this.assertIconBelongsToUser(body.icon, user);
          project.icon = body.icon;
        }
      }

      if ("retentionDays" in body) {
        project.retentionDays = body.retentionDays ?? undefined;
      }

      if ("coverageTarget" in body) {
        project.coverageTarget = body.coverageTarget ?? undefined;
      }

      if ("trustServerErrors" in body) {
        project.trustServerErrors = body.trustServerErrors ?? undefined;
      }

      if ("jobMergePolicy" in body) {
        project.jobMergePolicy = body.jobMergePolicy ?? undefined;
      }

      if ("tagColors" in body) {
        project.tagColors = body.tagColors ?? undefined;
      }

      if ("kanbanColumnConfig" in body) {
        project.kanbanColumnConfig = body.kanbanColumnConfig ?? undefined;
      }

      if ("preferredLanguage" in body) {
        // Empty string from the client (e.g. the "no preference"
        // sentinel) gets normalized to undefined so MCP can detect
        // "unset" cleanly with a falsy check.
        const lang = body.preferredLanguage?.trim();
        project.preferredLanguage = lang ? lang : undefined;
      }

      if ("repositoryUrl" in body) {
        // Same normalisation as `preferredLanguage`: an empty string from a
        // cleared form field means "unset", not "the empty URL".
        const url = body.repositoryUrl?.trim();
        const next = url ? url : undefined;
        // A connected project's URL is its repository's (#Q4362): one source
        // of truth, which a hand edit would contradict. Sending it unchanged
        // (a form saving every field) is fine.
        if (
          (next ?? "") !== (project.repositoryUrl ?? "") &&
          (await this.alepha
            .inject(ProjectRepositoryService)
            .connectionOf(project.id))
        ) {
          throw new ConflictError(
            "This project is connected to a repository: its repository URL is the connected repository's. Disconnect the repository in Settings to change it.",
          );
        }
        project.repositoryUrl = next;
      }

      await this.projects.save(project);
      if (body.title && project.organizationId) {
        await this.organizations.updateById(project.organizationId, {
          name: body.title,
        });
      }
      // Scoped, unlike `create` and `delete`. Those two are app-layer events:
      // a creation belongs to the deployment rather than to a project that
      // did not exist yet, and a deletion outlives the scope it would have
      // been filed under. By the time somebody edits settings there is a
      // project to read the row on.
      await this.audits.project.logSuccess("update", {
        ...this.audits.actor(user),
        ...this.audits.scope(project.id),
        resourceType: "project",
        resourceId: String(project.id),
        description: project.title,
        metadata: { fields: Object.keys(body) },
      });

      return this.projectMapper.toResource(
        project,
        await this.projectSecurity.capabilityRowsOf(project.id),
      );
    },
  });

  protected async assertIconBelongsToUser(
    iconId: string,
    user: UserAccountToken,
  ): Promise<void> {
    const found = await this.fileRepo.findOne({
      where: {
        id: { eq: iconId },
        creator: { eq: user.id },
        bucket: { eq: this.iconBucket.name },
      },
    });
    if (!found) {
      throw new BadRequestError("Invalid icon reference");
    }
  }

  getProjectById = $action({
    path: "/getProjectById/:id",
    method: "GET",
    use: [this.ownsProject("project:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: projectResourceSchema.extend({
        member: organizationMembers.schema.optional(),
        /**
         * The viewer's open work here, through the module that owns it
         * (`AssignedWorkRegistry`). Kept for published CLIs; the web app
         * reads `QuestController.getMyActiveQuests`.
         */
        quests: z.array(assignedWorkItemSchema),
        /**
         * Total number of members in this project (including the viewer).
         */
        memberCount: z.integer(),
        /**
         * What the caller may do in THIS project: application permission AND
         * rank AND capability, resolved server-side into one flat list.
         *
         * ⚠️ On the EXTENDED response, never on `projectResourceSchema`. That
         * schema is also the shape of `getMyProjects`, `getHomeOverview` and
         * the Kanban payload, and an effective set there would be computed per
         * project in a list.
         *
         * ⚠️ Declared here or it is silently dropped: the response schema is
         * what serializes, and the client would read `undefined` and hide
         * every control.
         */
        permissions: z.array(z.text()),
        /**
         * Which rank produced them, for the surfaces that NAME it rather than
         * gate on it. Absent for a privileged identity, which holds no rank.
         */
        rank: z.object({ key: z.text(), name: z.text() }).optional(),
      }),
    },
    handler: async ({ params, user }) => {
      const project = this.owned.get<Project>();
      const organizationId = project.organizationId!;

      // One step (#Q2636): on D1, and on MCP above all, every sequential read
      // is a round trip to the primary, and none of these needs another.
      const [member, memberCount, capabilityRows, quests] = await Promise.all([
        // Under the key the gate read it with, so this is the gate's row and
        // not a second query.
        this.gateMemo.resolve(
          ResourceGateMemoProvider.membershipKey({
            table: "organization_members",
            resourceColumn: "organizationId",
            resourceId: organizationId,
            userColumn: "userId",
            userId: user.id,
          }),
          () =>
            this.organizationMembers.findOne({
              where: {
                organizationId: { eq: organizationId },
                userId: { eq: user.id },
              },
            }),
        ),
        this.organizationMembers.count({
          organizationId: { eq: organizationId },
        }),
        // The gate already read these for this request, so the memo answers
        // without a second query.
        this.projectSecurity.capabilityRowsOf(params.id),
        this.assignedWork.of(project.id, user.id),
      ]);

      return {
        ...this.projectMapper.toResource(project, capabilityRows),
        quests,
        member,
        memberCount,
        // Off the membership row the gate already read, and the definitions
        // and capability rows the request has already paid for.
        ...(await this.projectPermissions.of(params.id, user, member)),
      };
    },
  });

  /**
   * Resolve a project by its URL slug.
   *
   * The `project` route layout calls this once per navigation and seeds
   * `currentProjectAtom` with the result; every other project endpoint still
   * takes an integer `projectId`, read off that atom. That is what keeps slug
   * routing out of the rest of the API surface.
   *
   * ⚠️ **ranks: imperative.** `$owns` cannot gate this one — it looks a
   * resource up by primary key from a path param, and this param is not the
   * key. The check is therefore explicit, through the ranks module's own
   * imperative `assert`, naming the same `project:read` every other
   * project-scoped read now names on its gate. A slug is guessable in a way an
   * id is not, so this is the only thing standing between a typed URL and
   * another tenant's project.
   */
  getProjectBySlug = $action({
    // An instance admin reads a project they belong to as its member, rank
    // included (#Q4538).
    use: [$secure({ permissions: ["project:read"], privileged: "identity" })],
    method: "GET",
    path: "/projects/by-slug/:slug",
    schema: {
      params: z.object({
        slug: z.string(),
      }),
      response: projectResourceSchema.extend({
        member: organizationMembers.schema.optional(),
        /**
         * The viewer's open work here, through the module that owns it
         * (`AssignedWorkRegistry`). Kept for published CLIs; the web app
         * reads `QuestController.getMyActiveQuests`.
         */
        quests: z.array(assignedWorkItemSchema),
        /**
         * Total number of members in this project (including the viewer).
         */
        memberCount: z.integer(),
        /**
         * What the caller may do in THIS project: application permission AND
         * rank AND capability, resolved server-side into one flat list.
         *
         * ⚠️ On the EXTENDED response, never on `projectResourceSchema`. That
         * schema is also the shape of `getMyProjects`, `getHomeOverview` and
         * the Kanban payload, and an effective set there would be computed per
         * project in a list.
         *
         * ⚠️ Declared here or it is silently dropped: the response schema is
         * what serializes, and the client would read `undefined` and hide
         * every control.
         */
        permissions: z.array(z.text()),
        /**
         * Which rank produced them, for the surfaces that NAME it rather than
         * gate on it. Absent for a privileged identity, which holds no rank.
         */
        rank: z.object({ key: z.text(), name: z.text() }).optional(),
      }),
    },
    handler: async ({ params, user }) => {
      // Soft-deleted rows are filtered out by the repository, so a deleted
      // project does not resolve by its old slug.
      const found = await this.projects.findOne({
        where: { slug: { eq: params.slug } },
      });

      if (!found) {
        throw new NotFoundError("Project not found");
      }

      const project = found;

      // Read ONCE, and used for two things: the gate below and the `member`
      // field of the response. This handler used to read it twice - once
      // inside `assertMember` and once for the field - which is six sequential
      // awaits in the loader every project navigation runs.
      const member = await this.organizationMembers.findOne({
        where: {
          organizationId: { eq: project.organizationId! },
          userId: { eq: user.id },
        },
      });

      if (!member && !this.projectSecurity.bypassesMembership(user)) {
        // The same 404 as an unknown slug, so a refusal never tells a caller
        // whether the slug names a real project.
        throw new NotFoundError("Project not found");
      }

      await this.ranks.assert(project.organizationId!, "project:read", user);

      const memberCount = await this.organizationMembers.count({
        organizationId: { eq: project.organizationId! },
      });

      return {
        ...this.projectMapper.toResource(
          project,
          await this.projectSecurity.capabilityRowsOf(project.id),
        ),
        quests: await this.assignedWork.of(project.id, user.id),
        member,
        memberCount,
        ...(await this.projectPermissions.of(project.id, user, member)),
      };
    },
  });

  getProjectMembers = $action({
    path: "/getProjectMembers/:id",
    method: "GET",
    use: [
      // Same reasoning as `getMyProjects`: members are invited and removed
      // from the settings page that reads this list, so a freshness window
      // hid the owner's own change from them.
      $etag({
        control: { private: true, noCache: true },
      }),
      // The rows carry full user records, emails included, so they take
      // `member:read`: `project:read` is the floor a viewer of an open
      // project holds (#Q3794). `getProjectUsers` is the public card.
      this.ownsProject("member:read"),
    ],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.array(
        organizationMembers.schema.extend({
          user: users.schema,
        }),
      ),
    },
    handler: async ({ params }) => {
      const projectMembers = await this.membersWith.findMany({
        where: {
          organizationId: {
            eq: await this.projectSecurity.organizationIdOf(params.id),
          },
        },
        include: { user: true },
      });

      const membersWithUsers: Array<
        OrganizationMember & {
          user: User;
        }
      > = [];

      for (const member of projectMembers) {
        if (!member.user) {
          // A membership whose account is gone. The row survives the user by
          // design, but the members list has nothing to show for it.
          this.log.warn(
            `User with id ${member.userId} not found for member ${member.id}`,
          );
          continue;
        }
        membersWithUsers.push({ ...member, user: member.user });
      }

      // Sort by owner first, then by creation date.
      //
      // Off `rank`, not off the frozen `owner` boolean: that column's database
      // default is `true` and cannot be changed, so it is only ever as correct
      // as its writers, and it has two of them. `rank` is the one answer.
      const isOwner = (member: { rank?: string }) => member.rank === "owner";

      return membersWithUsers.sort((a, b) => {
        if (isOwner(a) && !isOwner(b)) return -1;
        if (!isOwner(a) && isOwner(b)) return 1;
        return (
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
      });
    },
  });

  deleteProjectById = $action({
    method: "POST",
    path: "/deleteProjectById/:id",
    use: [this.ownsAsOwner("project:delete")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      // Shared with the admin shell's delete — see `ProjectDeletionService`
      // for why the cascade is not written out twice.
      const deleted = await this.projectDeletion.deleteProject(params.id);

      // The title comes back from the service because it is read before the
      // cascade: once the row is gone, an id names nothing.
      if (deleted) {
        await this.audits.project.logSuccess("delete", {
          ...this.audits.actor(user),
          severity: "warning",
          resourceType: "project",
          resourceId: String(deleted.id),
          description: deleted.title,
        });
      }

      return { ok: true };
    },
  });

  /**
   * Put the project away (#Q2601): it leaves the switcher, Spotlight and
   * Home, and stays in My projects marked Archived. Nothing is deleted, and
   * members, ranks and sigils are untouched. Since #Q4051 it is read-only:
   * every write but unarchiving and deleting is refused.
   *
   * Gated on `project:delete`, which is owner-only structurally: archiving
   * is the soft half of ending a project, and a permission of its own would
   * have to join the never-grantable list to mean the same thing.
   */
  archiveProject = $action({
    use: [this.ownsAsOwner("project:delete")],
    method: "POST",
    path: "/projects/:id/archive",
    schema: {
      params: z.object({ id: z.integer() }),
      response: projectResourceSchema,
    },
    handler: async ({ user }) =>
      this.setArchived(this.owned.get<Project>(), true, user),
  });

  /**
   * The way back from {@link ProjectController.archiveProject}, same gate.
   */
  unarchiveProject = $action({
    use: [this.ownsAsOwner("project:delete")],
    method: "POST",
    path: "/projects/:id/unarchive",
    schema: {
      params: z.object({ id: z.integer() }),
      response: projectResourceSchema,
    },
    handler: async ({ user }) =>
      this.setArchived(this.owned.get<Project>(), false, user),
  });

  protected async setArchived(
    project: Project,
    archived: boolean,
    user: UserAccountToken,
  ) {
    await this.alepha
      .inject(ProjectArchiveGuard)
      .setArchived(project, archived, user);

    return this.projectMapper.toResource(
      project,
      await this.projectSecurity.capabilityRowsOf(project.id),
    );
  }

  leaveProject = $action({
    method: "POST",
    path: "/leaveProject/:id",
    use: [$secure({ permissions: ["project:read"] })],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.memberService.leave(
        await this.projectSecurity.organizationIdOf(params.id),
        user,
      );
      return { ok: true };
    },
  });

  /**
   * Hand the project to somebody else, and stop being its owner.
   *
   * ## One guarded statement, in the framework
   *
   * D1 has no transactions (see #Q1926), so a demote-then-promote pair can
   * leave the project with **no** owner if the second write fails, and a
   * promote-then-demote pair can leave it with **two**. Neither state is
   * expressible anywhere else in this application: `getProjectMembers` sorts
   * on one owner, the quota counts them, and `leaveProject` refuses the one.
   *
   * So `MemberService.transfer` swaps both ranks in one `UPDATE` whose WHERE
   * re-checks that the caller still owns and the target is still a member,
   * and answers 409 when the membership changed underneath. It wraps that in
   * its own transaction for Postgres; this action declares none (#Q2556).
   *
   * ## What it is not
   *
   * Not a rank assignment. `assignRank` refuses `owner` as a target on
   * purpose: a rank you can be GIVEN is not ownership, and this act demotes
   * the person performing it, which no assignment does. The promoter's new
   * rank is theirs to choose and defaults to `member`.
   */
  transferOwnership = $action({
    // `member:manage` gets the gate to load the rows; being the owner is
    // checked below, off the membership row the gate read. Transfer is
    // deliberately not a permission - a rank that could be granted the right
    // to take ownership away would make ownership grantable.
    use: [this.ownsProject("member:manage")],
    method: "POST",
    path: "/projects/:id/transfer",
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        userId: z.uuid(),
        /**
         * What the outgoing owner becomes. Chosen in the confirmation, and
         * `member` when the caller says nothing: every project has that rank,
         * whatever else it has.
         */
        rank: z.text({ maxLength: 64 }).optional(),
      }),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      const project = this.owned.get<Project>();
      await this.memberService.transfer(
        project.organizationId!,
        body.userId,
        body.rank,
        user,
      );

      return { ok: true };
    },
  });

  /**
   * The owner removes somebody from the project.
   *
   * The mirror of {@link ProjectController.leaveProject}, and deliberately a
   * separate action rather than a `userId` parameter on that one: leaving is
   * something any member may do to themselves, and removing is something only
   * the owner may do to somebody else. One action with two gates inside it is
   * how those two rules end up sharing a bug.
   *
   * It reuses `leaveProject`'s handling of the departing member's work,
   * because the row disappears either way and half-done quests must not go
   * with it: accepted-but-unfinished quests are unassigned so somebody else
   * can pick them up, and completed ones stay attributed - `acceptedBy` on a
   * finished quest is a record of who did it, not a claim on it.
   *
   * ⚠️ Nothing is sent to the removed user. Their next request simply stops
   * finding the project. That is the same silence `leaveProject` has, and it
   * is a deliberate hold rather than an oversight: notifying somebody they
   * were removed is a decision about tone with no obvious right answer, and
   * `$notification` would need a template, a category and an unsubscribe
   * story for it.
   */
  removeMember = $action({
    method: "POST",
    path: "/removeMember/:id/:userId",
    use: [this.ownsProject("member:manage")],
    schema: {
      params: z.object({
        id: z.integer(),
        userId: z.uuid(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const project = this.owned.get<Project>();
      await this.memberService.remove(
        project.organizationId!,
        params.userId,
        user,
      );

      return { ok: true };
    },
  });
}
