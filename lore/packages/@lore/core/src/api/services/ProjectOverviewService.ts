import { $inject, Alepha } from "alepha";
import { files } from "alepha/api/files";
import {
  MemberService as OrganizationMemberService,
  organizationMembers,
  organizations,
  RankService,
} from "alepha/api/organizations";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider } from "alepha/orm";
import {
  ResourceGateMemoProvider,
  SecurityProvider,
  type UserAccountToken,
} from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { type Project, projects } from "../entities/projects.ts";
import { coreRelations } from "../relations/coreRelations.ts";
import type { CapabilityKey } from "../schemas/capabilityKeySchema.ts";
import { CapabilityRegistry } from "../schemas/CapabilityRegistry.ts";
import type { JobMergePolicy } from "../schemas/jobMergePolicy.ts";
import type { KanbanCardStyle } from "../schemas/kanbanCardStyle.ts";
import type { KanbanColumnConfigMap } from "../schemas/kanbanColumnSchema.ts";
import type { PaletteColor } from "../schemas/paletteColorSchema.ts";
import { ProjectSlugService } from "../schemas/ProjectSlugService.ts";
import type { ReviewPolicy } from "../schemas/reviewPolicy.ts";
import { ProjectPermissions } from "../security/ProjectPermissions.ts";
import { AssignedWorkRegistry } from "./AssignedWorkRegistry.ts";
import { CoreBuckets } from "./CoreBuckets.ts";
import { DefaultRankService } from "./DefaultRankService.ts";
import { LoreAudits } from "./LoreAudits.ts";
import { McpProjectScope } from "./McpProjectScope.ts";
import { MentionEvents } from "./MentionEvents.ts";
import { ProjectCapabilityHooks } from "./ProjectCapabilityHooks.ts";
import { ProjectCountRegistry } from "./ProjectCountRegistry.ts";
import { ProjectLimits } from "./ProjectLimits.ts";
import { ProjectReaderPermissions } from "./ProjectReaderPermissions.ts";
import { ProjectRecencyService } from "./ProjectRecencyService.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";
import { ProjectResourceMapper } from "./ProjectResourceMapper.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";
import { UserDockService } from "./UserDockService.ts";

/**
 * Home overview, project detail assembly, slug availability, and project
 * create/update orchestration extracted from `ProjectController` (#E230, #Q5468).
 */
export class ProjectOverviewService {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  projects = $repository(projects);
  protected readonly organizations = $repository(organizations);
  protected readonly organizationMembers = $repository(organizationMembers);
  protected readonly usersWith = $repository(coreRelations, "users");
  protected readonly fileRepo = $repository(files);
  protected readonly memberService = $inject(OrganizationMemberService);
  protected readonly mentionEvents = $inject(MentionEvents);
  protected readonly projectMapper = $inject(ProjectResourceMapper);
  protected readonly limits = $inject(ProjectLimits);
  protected readonly slugs = $inject(ProjectSlugService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly capabilityRegistry = $inject(CapabilityRegistry);
  protected readonly audits = $inject(LoreAudits);
  protected readonly dock = $inject(UserDockService);
  protected readonly counts = $inject(ProjectCountRegistry);
  protected readonly assignedWork = $inject(AssignedWorkRegistry);
  protected readonly gateMemo = $inject(ResourceGateMemoProvider);
  protected readonly recency = $inject(ProjectRecencyService);
  protected readonly projectPermissions = $inject(ProjectPermissions);
  protected readonly ranks = $inject(RankService);
  protected readonly readers = $inject(ProjectReaderPermissions);
  protected readonly defaultRanks = $inject(DefaultRankService);
  protected readonly capabilityHooks = $inject(ProjectCapabilityHooks);
  protected readonly security = $inject(SecurityProvider);
  protected readonly buckets = $inject(CoreBuckets);

  /**
   * Reserve-and-collision gate for a project slug.
   *
   * `exceptProjectId` lets a rename re-assert its own current slug without
   * colliding with itself.
   *
   * ⚠️ `findOne` filters soft-deleted rows out, so a deleted project's slug is
   * invisible here while the UNIQUE index still enforces it. That would turn a
   * reuse into a constraint violation (a 500) instead of this clean 409 — which
   * is why `ProjectDeletionService.deleteProject` clears the slug rather
   * than leaving it on the tombstone.
   */
  public async assertSlugAvailable(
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
   * The one answer to "can this slug be claimed", shared by
   * {@link assertSlugAvailable} and `checkProjectName`, so the wizard's tick
   * and the create call are the same question asked twice rather than two rules
   * that can drift.
   */
  public async slugAvailability(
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
   * Check name availability for the creation wizard.
   */
  public async checkProjectName(title: string) {
    const slug = this.slugs.slugify(title);
    if (!slug) {
      return { slug, available: true };
    }
    const status = await this.slugAvailability(slug);
    return status === "available"
      ? { slug, available: true }
      : { slug, available: false, reason: status };
  }

  /**
   * Creates the organization, the project, its owner and its capabilities.
   */
  public async createProject(
    body: {
      title: string;
      icon?: string;
      capabilities?: Array<{
        key: CapabilityKey;
        options?: Record<string, boolean>;
      }>;
    },
    user: UserAccountToken,
  ) {
    const maxProjectsPerUser = await this.limits.maxProjectsPerUser();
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
    // Every option checked before opening the transaction so an unknown one
    // fails fast with a clean 400.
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

    const { project, rows } = await this.database.transactional(async () => {
      const organization = await this.organizations.create({
        name: body.title,
      });

      const created = await this.projects.create({
        ...columns,
        slug: slug || undefined,
        createdBy: user.id,
        organizationId: organization.id,
      });

      // A title that transliterates to nothing (e.g. "日本語") has no slug
      // until the row has an id, so this is the one path that writes the slug
      // twice. It cannot collide: `isReserved` keeps the `project-<n>`
      // namespace out of user hands.
      if (!created.slug) {
        created.slug = this.slugs.fallbackSlug(created.id);
        await this.projects.save(created);
      }

      await this.memberService.addOwner(organization.id, user.id);
      // The owner's default mention row, in-app only (#Q4802).
      await this.mentionEvents.subscribe(created.id, user.id);
      const createdCapabilities =
        await this.projectSecurity.capabilities.createMany(
          capabilityRows.map((row) => ({ projectId: created.id, ...row })),
        );

      return { project: created, rows: createdCapabilities };
    });
    const projectId = project.id;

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
  }

  /**
   * One-shot Home page bootstrap: every project the user is a member of,
   * batched counts/capabilities/recency, and creation quota state.
   */
  public async getHomeOverview(user: UserAccountToken) {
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
      held,
    ] = await Promise.all([
      // Work's two numbers, each through the module that owns it
      // (`ProjectCountRegistry`, #E75 #Q2623): zero without Work.
      this.counts.count("areas", projectIds),
      this.counts.count("openQuests", projectIds),
      // Third batched read on the same id list. The Home cards, the create
      // menu and the sidebar all read the capability set, and one query per
      // card is N database round trips for a list already in memory.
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
      // What the reader's rank holds in each project: a count is zero for a
      // rank that does not read what it counts, as on the home board
      // (#Q6407). Membership alone is not enough.
      this.readers.of(user, result),
    ]);
    const reads = (projectId: number, permission: string) =>
      this.readers.grants(held.get(projectId) ?? [], permission);
    const lastActivityAt = new Map(
      lastActivity.map((entry) => [entry.projectId, entry.at]),
    );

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
        areaCount: reads(it.id, "area:read") ? (areaCounts.get(it.id) ?? 0) : 0,
        openQuestCount: reads(it.id, "quest:read")
          ? (openQuestCounts.get(it.id) ?? 0)
          : 0,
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
  }

  /**
   * Update an already gate-loaded project row.
   */
  public async updateProject(
    project: Project,
    body: {
      title?: string;
      icon?: string | null;
      preferredLanguage?: string | null;
      repositoryUrl?: string | null;
      retentionDays?: number | null;
      coverageTarget?: number | null;
      trustServerErrors?: boolean | null;
      errorAutoResolveHours?: number | null;
      jobMergePolicy?: JobMergePolicy | null;
      reviewPolicy?: ReviewPolicy | null;
      tagColors?: Record<string, PaletteColor> | null;
      kanbanColumnConfig?: KanbanColumnConfigMap | null;
      kanbanCardStyle?: KanbanCardStyle | null;
    },
    user: UserAccountToken,
  ) {
    const previousSlug = project.slug;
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

    if ("errorAutoResolveHours" in body) {
      project.errorAutoResolveHours = body.errorAutoResolveHours ?? undefined;
    }

    if ("jobMergePolicy" in body) {
      project.jobMergePolicy = body.jobMergePolicy ?? undefined;
    }

    if ("reviewPolicy" in body) {
      project.reviewPolicy = body.reviewPolicy ?? undefined;
    }

    if ("tagColors" in body) {
      project.tagColors = body.tagColors ?? undefined;
    }

    if ("kanbanColumnConfig" in body) {
      project.kanbanColumnConfig = body.kanbanColumnConfig ?? undefined;
    }

    if ("kanbanCardStyle" in body) {
      project.kanbanCardStyle = body.kanbanCardStyle ?? undefined;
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

    await this.database.transactional(async () => {
      if (project.slug && project.slug !== previousSlug) {
        const syncedUrl = await this.alepha
          .inject(ProjectRepositoryService)
          .syncLoreProjectSlug(project.id, project.slug);
        if (syncedUrl) {
          project.repositoryUrl = syncedUrl;
        }
      }
      await this.projects.save(project);
      if (body.title && project.organizationId) {
        await this.organizations.updateById(project.organizationId, {
          name: body.title,
        });
      }
    });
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
  }

  /**
   * Assemble the extended project detail response for an already-gated
   * project row (`getProjectById`).
   */
  public async getProjectByIdDetail(project: Project, user: UserAccountToken) {
    const organizationId = project.organizationId!;

    // One step (#Q2636): on MCP above all, every sequential read is one more
    // database round trip, and none of these needs another.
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
      this.projectSecurity.capabilityRowsOf(project.id),
      this.assignedWork.of(project.id, user.id),
    ]);

    return {
      ...this.projectMapper.toResource(project, capabilityRows),
      quests,
      member,
      memberCount,
      // Off the membership row the gate already read, and the definitions
      // and capability rows the request has already paid for.
      ...(await this.projectPermissions.of(project.id, user, member)),
    };
  }

  /**
   * Resolve a project by its URL slug with imperative membership + rank checks
   * and return its extended detail payload (`getProjectBySlug`).
   */
  public async getProjectBySlugDetail(slug: string, user: UserAccountToken) {
    // Soft-deleted rows are filtered out by the repository, so a deleted
    // project does not resolve by its old slug.
    const found = await this.projects.findOne({
      where: { slug: { eq: slug } },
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
    // A pinned request (a run key's, #Q5852) reads its own project only.
    this.alepha.inject(McpProjectScope).resolved(project.id);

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
  }

  protected async assertIconBelongsToUser(
    iconId: string,
    user: UserAccountToken,
  ): Promise<void> {
    const found = await this.fileRepo.findOne({
      where: {
        id: { eq: iconId },
        creator: { eq: user.id },
        bucket: { eq: this.buckets.projectIcons.name },
      },
    });
    if (!found) {
      throw new BadRequestError("Invalid icon reference");
    }
  }
}
