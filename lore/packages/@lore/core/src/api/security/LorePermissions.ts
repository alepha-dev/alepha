import { $permission } from "alepha/security";

import { LoreRankBounds } from "./LoreRankBounds.ts";

/**
 * Lore's permission vocabulary, declared once.
 *
 * ## ⚠️ These names can never change
 *
 * A rank definition stores permission strings as **data**
 * (`organization_ranks`), so renaming `folio:write` silently drops
 * it from every custom rank that held it - on a deploy that looks like a
 * relabelling, with nothing going red. It is the same class of failure as the
 * `features.milestones` key that took production down in 2026-08: a name that
 * looks internal, and is not.
 *
 * `group:name` therefore joins the list of identifiers this repository never
 * renames, beside the keys of any required JSON field, the storage bucket literals and
 * `$sequence` property names. What a permission is CALLED is the `label` key,
 * which is free to change because nothing stores it.
 *
 * ## The sizing rule
 *
 * A permission exists when somebody would plausibly grant it to one person and
 * withhold it from another. `folio:read` and `folio:write` yes; a separate
 * permission for reading a folio's title, no. When in doubt, fewer: a matrix
 * of eighty checkboxes is not a feature, it is a dare.
 *
 * ## Groups, and which capability owns each
 *
 * One group per surface, in the shape a downstream app's catalogue arrived at
 * (one group per nav destination, `view` gating the page). Which capability
 * owns a group is declared on the **capability**, in
 * `CapabilityRegistry.permissionGroups`, not here: `$permission` stays
 * capability-agnostic because a second consumer has no capabilities at all.
 *
 * The groups no capability claims - `project`, `member`, `rank`, `capability`,
 * `invitation`, `stats` - are Core, and always shown in the matrix. That set
 * is duplicated nowhere: `capability-permission-groups.spec.ts` asserts every
 * declared group is either claimed by a capability or on that list, so a new
 * group cannot become invisible in the matrix while still gating endpoints.
 *
 * ## One act no rank may be given, and one it always has
 *
 * `project:delete` is **owner-only, hard-coded** (#Q3736): a real registered
 * string so a gate can read it, and never grantable. `capability:manage` was
 * owner-only too until #Q3736 and is now an Admin's by default. It stays
 * separate from `project:update` because turning a capability ON widens every
 * rank's effective set at once, the actor's own included: a rank can hold
 * `project:update` without holding that.
 *
 * `project:read` is a **floor**: every rank holds it. A member whose rank
 * cannot open the project is a removal expressed badly, and removing a member
 * already says it properly.
 *
 * Transferring ownership is deliberately **not** a permission. It is what the
 * `owner` rank IS, structurally, and a permission for it would be a way to
 * give away something the giver holds by identity rather than by grant.
 */
export class LorePermissions {
  /**
   * The floor and the ceiling, re-exported from {@link LoreRankBounds}.
   *
   * ⚠️ They live in a file of their own because THIS file imports
   * `$permission`, whose barrel has no browser condition - so the rank editor
   * cannot import this class at all. Read the note there before moving them
   * back.
   */
  public static readonly FLOOR = LoreRankBounds.FLOOR;

  public static readonly OWNER_ONLY = LoreRankBounds.OWNER_ONLY;

  /**
   * ⚠️ **The acceptance criterion of the whole epic**: what a plain member can
   * do today, derived from the gates themselves.
   *
   * "No existing project changes behaviour" means exactly this list. It is
   * what the built-in `member` rank grants, so a project that never touches
   * its ranks behaves after the epic precisely as it did before.
   *
   * Every entry corresponds to a gate that is member-gated today - no
   * `owner: true`, no `assertOwner` - and `member-permission-defaults.spec.ts`
   * asserts that this list, {@link OWNER_TODAY} and {@link OUT_OF_SCOPE}
   * together cover every declared permission exactly once, so a permission
   * added later cannot quietly land on neither side.
   */
  public static readonly MEMBER_DEFAULT: string[] = [
    "project:read",
    "member:read",
    "stats:read",
    "quest:read",
    "quest:create",
    "quest:update",
    "quest:delete",
    "epic:read",
    "epic:write",
    "release:read",
    "area:read",
    "folio:read",
    "folio:write",
    // Build (#E162, #E219): every member clones and pushes.
    "code:read",
    "code:write",
    "app:read",
    "artifact:read",
    "artifact:push",
    "error:read",
    "quality:read",
    "quality:push",
    // Which machines (#E205) the project holds or may use, and whether
    // they are up: every member's.
    "machine:read",
    // Which accounts the project holds (#E206): their names, providers and
    // capabilities, never a secret.
    "account:read",
    "feedback:read",
    // Plan's Requirements (#E153): every member writes personas (answer 75).
    "persona:read",
    "persona:write",
    // Sign in as a persona on a copy whose mode allows it (#Q4599): Verify
    // runs are member work; the owner's gate is the copy's mode.
    "persona:signin",
    "usecase:read",
    "usecase:write",
    "requirement:read",
    "requirement:write",
    // Chat (#E161): every member reads and writes the rooms they can see.
    "chat:read",
    "chat:write",
  ];

  /**
   * What only the project's owner can do today.
   *
   * Grantable to a rank - that is the whole point of the epic - but absent
   * from {@link MEMBER_DEFAULT}, so nothing changes until somebody creates a
   * rank that carries one; the built-in Admin carries all of them but
   * {@link OWNER_ONLY}, the subset that never becomes grantable.
   */
  public static readonly OWNER_TODAY: string[] = [
    "project:update",
    "project:delete",
    "capability:manage",
    "member:manage",
    "rank:manage",
    "invitation:create",
    "release:manage",
    "area:manage",
    // Creating and deleting git repositories (#E162, #E219): an Admin's.
    "code:admin",
    // Native Lore CI (#E231, #Q5506): dispatching/cancelling/rerunning
    // pipelines and managing encrypted project CI secrets.
    "ci:run",
    "ci:secrets",
    "app:manage",
    "deploy:manage",
    // Starting, re-running and cancelling the connected repository's GitHub
    // workflows (#Q4366): held by the ranks that deploy.
    "deploy:workflow",
    "artifact:delete",
    "sigil:manage",
    "error:triage",
    // Machines (#E205), the TypeScript Bay's: enrolling, configuring,
    // upgrading, lending and deleting them. A rank question.
    "machine:create",
    "machine:update",
    "machine:delete",
    "machine:lend",
    // Accounts (#E206): adding, changing, rotating, revoking, moving and
    // deleting the project's external credentials, and lending them, which
    // hands one to another project. The migration maps them from the
    // permissions a rank held before them.
    "account:manage",
    "account:lend",
    // Prompts (#E174): the project's prompts, their triggers and pins, which
    // run on its machines, unattended, on whose subscription. Reading and
    // copying one is every member's.
    "prompt:manage",
    "feedback:triage",
    // Notifications (#Q3890): who is told of what. A member subscribes and
    // mutes themselves with neither.
    "subscription:read",
    "subscription:manage",
    // Validating a use case (#E153): the owner's and the Admin's, grantable.
    "usecase:validate",
    // Any room, any message (#E161).
    "chat:manage",
    // A project's bots (#E170): create, edit and delete them. Its own Core
    // group since bots stopped being Chat's (#Q5697): `chat:agent` until
    // then, rewritten by the `bots` migration.
    "bot:manage",
  ];

  /**
   * Application-scope permissions that no project rank ever narrows.
   *
   * There is no project to hold a rank in when a project is created.
   */
  public static readonly OUT_OF_SCOPE = LoreRankBounds.OUT_OF_SCOPE;

  /**
   * The assistant's permission, by name, for a gate that needs the string
   * ({@link aiChat}).
   */
  public static readonly AI_CHAT = "ai:chat";

  // ---------------------------------------------------------------------------
  // Core: the project itself. No capability owns these, so they are always in
  // the matrix, including for a project with every capability switched off.
  // ---------------------------------------------------------------------------

  /**
   * The floor. Every rank holds it, and the editor renders it all-on and
   * non-editable.
   */
  subscriptionRead = $permission({
    group: "subscription",
    name: "read",
    label: "permission.subscription.read",
    groupLabel: "permission.group.subscription",
    groupOrder: 19,
  });
  subscriptionManage = $permission({
    group: "subscription",
    name: "manage",
    label: "permission.subscription.manage",
  });

  projectRead = $permission({
    group: "project",
    name: "read",
    label: "permission.project.read",
    groupLabel: "permission.group.project",
    groupOrder: 1,
  });

  /**
   * The project's **identity**: title, description, slug, icon, repository
   * URL.
   *
   * ⚠️ It used to gate `setCapability` as well. That act is
   * `capability:manage` now, a separate grant (an Admin's by default since
   * #Q3736).
   */
  projectUpdate = $permission({
    group: "project",
    name: "update",
    label: "permission.project.update",
  });

  /**
   * Owner-only, structurally. Registered so the gate can name it; never
   * grantable to a rank.
   */
  projectDelete = $permission({
    group: "project",
    name: "delete",
    label: "permission.project.delete",
  });

  /**
   * Creating a project is an application-scope act - there is no project to
   * hold a rank in yet - so no rank ever narrows it.
   */
  projectCreate = $permission({
    group: "project",
    name: "create",
    label: "permission.project.create",
  });

  /**
   * Talking to the assistant at all (#Q4783): in the dock, with `@lore` in a
   * room, or to a project's bot. Application scope, like
   * {@link projectCreate}: a realm role grants it (`user` and `admin` hold
   * it), never a project rank, so it sits in {@link OUT_OF_SCOPE}.
   */
  aiChat = $permission({
    group: "ai",
    name: "chat",
    label: "permission.ai.chat",
    groupLabel: "permission.group.ai",
  });

  /**
   * Turning a capability on or off.
   *
   * ⚠️ Owner-only, structurally, and never grantable. Turning one ON widens
   * every rank's effective set at once, the actor's own included, and the
   * subset rule does not catch it: that rule governs what may be GRANTED, and
   * this is a switch.
   */
  capabilityManage = $permission({
    group: "capability",
    name: "manage",
    label: "permission.capability.manage",
    groupLabel: "permission.group.capability",
    groupOrder: 4,
  });

  /**
   * Reports. Core, like the Activity feed: each of its tabs declares its own
   * capability, and the page itself never disappears.
   */
  statsRead = $permission({
    group: "stats",
    name: "read",
    label: "permission.stats.read",
    groupLabel: "permission.group.stats",
    groupOrder: 6,
  });

  // ---------------------------------------------------------------------------
  // Work
  // ---------------------------------------------------------------------------

  questRead = $permission({
    group: "quest",
    name: "read",
    label: "permission.quest.read",
    groupLabel: "permission.group.quest",
    groupOrder: 10,
  });

  questCreate = $permission({
    group: "quest",
    name: "create",
    label: "permission.quest.create",
  });

  /**
   * Editing a quest, and every state move on it: accept, complete, reopen,
   * shelve, assign, move on the board.
   */
  questUpdate = $permission({
    group: "quest",
    name: "update",
    label: "permission.quest.update",
  });

  questDelete = $permission({
    group: "quest",
    name: "delete",
    label: "permission.quest.delete",
  });

  epicRead = $permission({
    group: "epic",
    name: "read",
    label: "permission.epic.read",
    groupLabel: "permission.group.epic",
    groupOrder: 11,
  });

  /**
   * Creating, editing, attaching to and advancing an epic.
   *
   * One verb rather than the quest's four, by the sizing rule: nobody grants
   * "may create an epic but not rename one".
   */
  epicWrite = $permission({
    group: "epic",
    name: "write",
    label: "permission.epic.write",
  });

  releaseRead = $permission({
    group: "release",
    name: "read",
    label: "permission.release.read",
    groupLabel: "permission.group.release",
    groupOrder: 12,
  });

  releaseManage = $permission({
    group: "release",
    name: "manage",
    label: "permission.release.manage",
  });

  areaRead = $permission({
    group: "area",
    name: "read",
    label: "permission.area.read",
    groupLabel: "permission.group.area",
    groupOrder: 13,
  });

  /**
   * Renaming, merging and deleting an area, and editing its description.
   */
  areaManage = $permission({
    group: "area",
    name: "manage",
    label: "permission.area.manage",
  });

  // ---------------------------------------------------------------------------
  // Knowledge
  // ---------------------------------------------------------------------------

  folioRead = $permission({
    group: "folio",
    name: "read",
    label: "permission.folio.read",
    groupLabel: "permission.group.folio",
    groupOrder: 20,
  });

  /**
   * Writing a folio, its directories and its attachments. One verb across all
   * three: a folio tree nobody may reorganise is a folio tree nobody may
   * write.
   */
  folioWrite = $permission({
    group: "folio",
    name: "write",
    label: "permission.folio.write",
  });

  // ---------------------------------------------------------------------------
  // Code (Build, #E162, #E219)
  // ---------------------------------------------------------------------------

  codeRead = $permission({
    group: "code",
    name: "read",
    label: "permission.code.read",
    groupLabel: "permission.group.code",
    groupOrder: 25,
  });

  codeWrite = $permission({
    group: "code",
    name: "write",
    label: "permission.code.write",
  });

  /**
   * Creating and deleting a repository. An Admin's, and never an MCP token's:
   * an MCP OAuth token is refused it (`LoreOAuthScopes`), so a repository is
   * created or deleted with a CLI login, a signed-in session or an API key.
   */
  codeAdmin = $permission({
    group: "code",
    name: "admin",
    label: "permission.code.admin",
  });

  // ---------------------------------------------------------------------------
  // CI (Build, #E231, #Q5506)
  // ---------------------------------------------------------------------------

  ciRun = $permission({
    group: "ci",
    name: "run",
    label: "permission.ci.run",
    groupLabel: "permission.group.ci",
    groupOrder: 26,
  });

  /**
   * Creating, rotating and deleting encrypted project CI secrets (#Q5506).
   * CLI-only in `LoreOAuthScopes`, never reachable over MCP or chat.
   */
  ciSecrets = $permission({
    group: "ci",
    name: "secrets",
    label: "permission.ci.secrets",
  });

  // ---------------------------------------------------------------------------
  // Apps
  // ---------------------------------------------------------------------------

  appRead = $permission({
    group: "app",
    name: "read",
    label: "permission.app.read",
    groupLabel: "permission.group.app",
    groupOrder: 30,
  });

  /**
   * Creating, renaming and deleting a deployed copy, and editing its address
   * and its deploy target.
   */
  appManage = $permission({
    group: "app",
    name: "manage",
    label: "permission.app.manage",
  });

  /**
   * Minting, rotating and deleting the credential a deployed copy reports
   * with.
   *
   * Its own group rather than a verb on `app` because it is the one act on
   * this page that hands out a secret, and an operator may reasonably let
   * somebody rename an app without letting them mint a token.
   */
  sigilManage = $permission({
    group: "sigil",
    name: "manage",
    label: "permission.sigil.manage",
    groupLabel: "permission.group.sigil",
    groupOrder: 31,
  });

  /**
   * Starting a deploy, rolling one back, and setting the variables a deployed
   * copy runs with.
   *
   * Its own group rather than a verb on `app`, for the reason `sigil:manage`
   * is: an operator may reasonably let somebody rename an app without letting
   * them push code into their cloud account. It is the most powerful act in
   * Lore - `NamingService` derives every resource as `<project>-<env>`, so a
   * deploy at `production` resolves the live database, the live bucket and the
   * live worker, with no sandbox between a valid caller and any of it.
   *
   * ⚠️ Grantable, and on nobody by default. `MEMBER_DEFAULT` does not carry
   * it, so nothing changes until an owner creates a rank that does.
   */
  deployManage = $permission({
    group: "deploy",
    name: "manage",
    label: "permission.deploy.manage",
    groupLabel: "permission.group.deploy",
    groupOrder: 36,
  });

  /**
   * Starting a workflow of the project's connected GitHub repository, with
   * its inputs, re-running a run or its failed jobs, and cancelling one
   * (#Q4366). Beside `deploy:manage`, since a workflow is how most projects
   * ship: an Admin holds it, a Member does not.
   */
  deployWorkflow = $permission({
    group: "deploy",
    name: "workflow",
    label: "permission.deploy.workflow",
    groupLabel: "permission.group.deploy",
    groupOrder: 36,
  });

  artifactRead = $permission({
    group: "artifact",
    name: "read",
    label: "permission.artifact.read",
    groupLabel: "permission.group.artifact",
    groupOrder: 32,
  });

  /**
   * Pushing a build or a container image into the registry.
   *
   * A write, and a consequential one: the next deploy of `latest` ships
   * whatever was pushed last, with every production secret. It used to ride
   * on `artifact:read`, which let a Viewer replace `latest` (#Q2501). A member
   * default, so CI keeps pushing, and in Admin and Contributor, never Viewer.
   */
  artifactPush = $permission({
    group: "artifact",
    name: "push",
    label: "permission.artifact.push",
  });

  /**
   * Removing a build from the registry, with its stored bytes.
   *
   * Not a member default, although pushing is: nothing a pipeline does needs
   * to take a build away. A forced push moves a pinned tag and drops the
   * superseded archive, so it requires this too.
   * A delete is irreversible and can remove the bytes a deployed copy would
   * be rolled back to, so it sits with the configuration acts and the Admin
   * preset carries it.
   */
  artifactDelete = $permission({
    group: "artifact",
    name: "delete",
    label: "permission.artifact.delete",
  });

  errorRead = $permission({
    group: "error",
    name: "read",
    label: "permission.error.read",
    groupLabel: "permission.group.error",
    groupOrder: 33,
  });

  /**
   * Resolving an error, ignoring one by rule, forwarding one to a quest and
   * deleting one.
   */
  errorTriage = $permission({
    group: "error",
    name: "triage",
    label: "permission.error.triage",
  });

  qualityRead = $permission({
    group: "quality",
    name: "read",
    label: "permission.quality.read",
    groupLabel: "permission.group.quality",
    groupOrder: 34,
  });

  /**
   * Recording a quality run (coverage and test totals) for a commit. Split
   * from `quality:read` for the reason `artifact:push` is: a Viewer writing
   * is a bug (#Q2501).
   */
  qualityPush = $permission({
    group: "quality",
    name: "push",
    label: "permission.quality.push",
  });

  /**
   * The project's machines (#E205): which ones it holds or may use, their
   * version, modules and state. No machine secret is ever readable.
   */
  machineRead = $permission({
    group: "machine",
    name: "read",
    label: "permission.machine.read",
    groupLabel: "permission.group.machine",
    groupOrder: 36,
  });

  /** Enrolling a machine in the project: mints its one-time token. */
  machineCreate = $permission({
    group: "machine",
    name: "create",
    label: "permission.machine.create",
  });

  /**
   * Renaming, configuring, upgrading and sending commands to a machine of
   * the project.
   */
  machineUpdate = $permission({
    group: "machine",
    name: "update",
    label: "permission.machine.update",
  });

  machineDelete = $permission({
    group: "machine",
    name: "delete",
    label: "permission.machine.delete",
  });

  /**
   * Lending a machine to another project, and taking it back: asked in
   * both.
   */
  machineLend = $permission({
    group: "machine",
    name: "lend",
    label: "permission.machine.lend",
  });

  /**
   * The project's accounts (#E206): reading their names, providers,
   * capabilities and hints. No secret is ever readable, with any
   * permission.
   */
  accountRead = $permission({
    group: "account",
    name: "read",
    label: "permission.account.read",
    groupLabel: "permission.group.account",
    groupOrder: 36,
  });

  /**
   * Adding, changing, rotating, revoking, moving and deleting them. Moving
   * asks it in the target project too.
   */
  accountManage = $permission({
    group: "account",
    name: "manage",
    label: "permission.account.manage",
  });

  /**
   * Lending one to another project, and ending a loan. Asked in both
   * projects to lend, since a loan hands the credential over; in either to
   * end one.
   */
  accountLend = $permission({
    group: "account",
    name: "lend",
    label: "permission.account.lend",
  });

  /**
   * Create, change and delete the project's prompts, their triggers and
   * where they are pinned (#E174; `automation:manage` until then). Reading
   * and copying one is every member's, and a run needs its prompt's own
   * permission.
   */
  promptManage = $permission({
    group: "prompt",
    name: "manage",
    label: "permission.prompt.manage",
    groupLabel: "permission.group.prompt",
    groupOrder: 36,
  });

  // ---------------------------------------------------------------------------
  // Support
  // ---------------------------------------------------------------------------

  feedbackRead = $permission({
    group: "feedback",
    name: "read",
    label: "permission.feedback.read",
    groupLabel: "permission.group.feedback",
    groupOrder: 40,
  });

  /**
   * Accepting a feedback item into quests, rejecting it, and removing it.
   */
  feedbackTriage = $permission({
    group: "feedback",
    name: "triage",
    label: "permission.feedback.triage",
  });

  // ---------------------------------------------------------------------------
  // Plan's Requirements (#E153): personas, use cases and requirements, each a
  // group of its own, claimed by Plan in `CapabilityRegistry.permissionGroups`.
  // ---------------------------------------------------------------------------

  personaRead = $permission({
    group: "persona",
    name: "read",
    label: "permission.persona.read",
    groupLabel: "permission.group.persona",
    groupOrder: 14,
  });
  personaWrite = $permission({
    group: "persona",
    name: "write",
    label: "permission.persona.write",
  });
  personaSignin = $permission({
    group: "persona",
    name: "signin",
    label: "permission.persona.signin",
  });

  usecaseRead = $permission({
    group: "usecase",
    name: "read",
    label: "permission.usecase.read",
    groupLabel: "permission.group.usecase",
    groupOrder: 15,
  });
  usecaseWrite = $permission({
    group: "usecase",
    name: "write",
    label: "permission.usecase.write",
  });
  /**
   * Validated / Changes requested on a use case: not "owner only", a
   * permission the owner and the built-in Admin hold (#Q3767).
   */
  requirementRead = $permission({
    group: "requirement",
    name: "read",
    label: "permission.requirement.read",
    groupLabel: "permission.group.requirement",
    groupOrder: 16,
  });
  requirementWrite = $permission({
    group: "requirement",
    name: "write",
    label: "permission.requirement.write",
  });

  usecaseValidate = $permission({
    group: "usecase",
    name: "validate",
    label: "permission.usecase.validate",
  });

  // ---------------------------------------------------------------------------
  // Chat (#E161): project rooms. Claimed by the `chat` capability in
  // `CapabilityRegistry.permissionGroups`. A Viewer reads open rooms, a
  // Member writes, an Admin manages any room.
  // ---------------------------------------------------------------------------

  chatRead = $permission({
    group: "chat",
    name: "read",
    label: "permission.chat.read",
    groupLabel: "permission.group.chat",
    groupOrder: 41,
  });
  chatWrite = $permission({
    group: "chat",
    name: "write",
    label: "permission.chat.write",
  });
  /**
   * Rename, archive and delete any room, and delete any message. A room's
   * creator does the first two on their own room without it.
   */
  chatManage = $permission({
    group: "chat",
    name: "manage",
    label: "permission.chat.manage",
  });

  // ---------------------------------------------------------------------------
  // Bots (#E170, #Q5697): a project's bots, `@lore` aside. Core, not Chat's:
  // a bot answers in the assistant panel and Agents mode with Chat off, so no
  // capability claims the group. Reading one is `project:read`.
  // ---------------------------------------------------------------------------

  /**
   * Create, edit and delete the project's bots (`chat:agent` until the bots
   * left Chat). Mentioning one in a room needs `chat:write` only.
   */
  botManage = $permission({
    group: "bot",
    name: "manage",
    label: "permission.bot.manage",
    groupLabel: "permission.group.bot",
    groupOrder: 42,
  });
}
