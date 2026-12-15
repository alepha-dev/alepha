import { $inject, Alepha } from "alepha";
import { users } from "alepha/api/users";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { displayName } from "../../web/app/services/displayName.ts";
import {
  type ProjectRepository,
  type RepositoryKey,
  projectRepositories,
} from "../entities/projectRepositories.ts";
import { projects } from "../entities/projects.ts";
import { GITHUB_BASE_URL } from "../schemas/codeProviderSchema.ts";
import type { GitHubConnectBody } from "../schemas/githubConnectBodySchema.ts";
import type { GitHubConnectCallbackBody } from "../schemas/githubConnectCallbackBodySchema.ts";
import type { GitHubConnectCallbackResult } from "../schemas/githubConnectCallbackResultSchema.ts";
import type { GitHubInstallLink } from "../schemas/githubInstallLinkSchema.ts";
import type { ProjectGitHubConnection } from "../schemas/projectGitHubConnectionSchema.ts";
import type { ProjectGitHubStatus } from "../schemas/projectGitHubStatusSchema.ts";
import { BestEffort } from "./BestEffort.ts";
import { GitHubAppService } from "./GitHubAppService.ts";
import { GitHubClient, type GitHubRepository } from "./GitHubClient.ts";
import { GitHubCodeAccounts } from "./GitHubCodeAccounts.ts";
import { GitHubStateService } from "./GitHubStateService.ts";
import { GitHubTokenService } from "./GitHubTokenService.ts";
import { LoreAudits } from "./LoreAudits.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * A project's GitHub repository (#Q4362, epic #E177): connected through the
 * instance App's install, one repository per project, kept by GitHub's
 * numeric id.
 *
 * ## Proving the member reaches the repository
 *
 * The install link carries a state bound to the member and the project. The
 * App asks the installer's authorization, so GitHub comes back with a user
 * code: {@link callback} exchanges it for a user token, lists
 * `GET /user/installations/:id/repositories` with it, and offers only what
 * that list holds.
 *
 * Where the App is already installed, GitHub's install page only opens the
 * installation's settings and never comes back (#Q4651). The same state then
 * rides GitHub's user authorization page instead, which comes back with a
 * user code and no installation: the callback lists
 * `GET /user/installations` with the user token, then each one's
 * repositories, and offers what the member can push to across them. The user token serves that one request and is dropped:
 * never stored, never logged. {@link attach} checks again with the App's own
 * token that the installation holds the repository.
 *
 * ## One source of truth for the URL
 *
 * A connected project's `repositoryUrl` is the repository's, written on
 * connect and on a rename; the links read it as they did. While connected,
 * the URL is not edited by hand (`ProjectController.updateProjectById`).
 *
 * ## Lifecycle
 *
 * {@link installationGone}, {@link repositoriesRemoved} and
 * {@link repositoryRenamed} are what GitHub's `installation`,
 * `installation_repositories` and `repository` deliveries do (#Q4364 wires
 * them): the project is left disconnected, saying why, or its names follow
 * the repository.
 */
export class ProjectRepositoryService {
  /**
   * The permission that edits the project's repository URL, and so connects.
   */
  public static readonly PERMISSION = "project:update";

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly rows = $repository(projectRepositories);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly apps = $inject(GitHubAppService);
  protected readonly client = $inject(GitHubClient);
  protected readonly tokens = $inject(GitHubTokenService);
  protected readonly states = $inject(GitHubStateService);
  protected readonly codeAccounts = $inject(GitHubCodeAccounts);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly audits = $inject(LoreAudits);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly bestEffort = $inject(BestEffort);

  protected readonly connectedListeners: Array<
    (row: ProjectRepository) => Promise<unknown>
  > = [];

  protected readonly disconnectedListeners: Array<
    (row: ProjectRepository) => Promise<unknown>
  > = [];

  /**
   * Runs after a member disconnects, in the background: a forge removing
   * what Lore wrote there (GitLab's webhook, #Q4971).
   */
  onDisconnected(listener: (row: ProjectRepository) => Promise<unknown>): void {
    this.disconnectedListeners.push(listener);
  }

  /**
   * Tells the disconnect listeners, in the background, that a connection
   * ended: by a member, a release of its account, or another connect of
   * its project replacing it.
   */
  ended(row: ProjectRepository): void {
    for (const listener of this.disconnectedListeners) {
      this.background.defer(async () => {
        await this.bestEffort.run("repository disconnected", () =>
          listener(row),
        );
      });
    }
  }

  /**
   * Makes way for a project's new connection: deletes the rows holding
   * the repository (a disconnected one of another project) and the
   * project's own, and tells the listeners that a live one ended.
   */
  async makeWay(projectId: number, key: RepositoryKey): Promise<void> {
    const own = await this.rows.findMany({
      where: { projectId: { eq: projectId } },
    });
    await this.rows.deleteMany(this.keyWhere(key));
    await this.rows.deleteMany({ projectId: { eq: projectId } });
    for (const row of own) {
      if (!row.disconnectedAt) this.ended(row);
    }
  }

  /**
   * Runs after every connect, in the background (#Q4367's backfill).
   */
  onConnected(listener: (row: ProjectRepository) => Promise<unknown>): void {
    this.connectedListeners.push(listener);
  }

  async status(projectId: number): Promise<ProjectGitHubStatus> {
    const available = (await this.apps.credentials()) !== undefined;
    const row = await this.rowOf(projectId);
    return {
      available,
      ...(row ? { connection: await this.resource(row) } : {}),
    };
  }

  /**
   * The repository a project is connected to now, or undefined.
   */
  async connectionOf(
    projectId: number,
  ): Promise<ProjectRepository | undefined> {
    const row = await this.rowOf(projectId);
    return row && !row.disconnectedAt ? row : undefined;
  }

  /**
   * The project's row, connected or not: a record made while it was
   * connected still reads its state after a disconnect.
   */
  async latestOf(projectId: number): Promise<ProjectRepository | undefined> {
    return await this.rowOf(projectId);
  }

  /**
   * The connected row holding a repository, or undefined: found by its
   * forge and id together (#E208), never by the id alone, which a GitLab
   * project and a GitHub repository may share.
   */
  async byRepositoryId(
    key: RepositoryKey,
  ): Promise<ProjectRepository | undefined> {
    const [row] = await this.rows.findMany({
      where: this.keyWhere(key),
      limit: 1,
    });
    return row && !row.disconnectedAt ? row : undefined;
  }

  /**
   * The GitHub App installation a connection is reached through, or the
   * clean refusal a GitLab repository gets from a GitHub-only feature
   * (#E208: workflows and the pull request lander stay GitHub's in v1).
   */
  installationOf(row: ProjectRepository, feature = "This"): number {
    if (row.codeProvider !== "github" || row.installationId === undefined) {
      throw new BadRequestError(
        row.codeProvider === "gitlab"
          ? `${feature} is not supported for GitLab yet`
          : `${feature} needs a repository reached through the GitHub App`,
      );
    }
    return row.installationId;
  }

  /**
   * Whether a row (a pull request, a connection) is of this repository on
   * its forge.
   */
  sameRepository(a: RepositoryKey, b: RepositoryKey): boolean {
    return (
      a.codeProvider === b.codeProvider &&
      a.baseUrl === b.baseUrl &&
      a.repositoryId === b.repositoryId
    );
  }

  /**
   * A GitHub repository's key: what GitHub's deliveries name.
   */
  githubKey(repositoryId: number): RepositoryKey {
    return {
      codeProvider: "github",
      baseUrl: GITHUB_BASE_URL,
      repositoryId,
    };
  }

  /**
   * The where-filter of one repository on its forge.
   */
  keyWhere(key: RepositoryKey) {
    return {
      codeProvider: { eq: key.codeProvider },
      baseUrl: { eq: key.baseUrl },
      repositoryId: { eq: key.repositoryId },
    };
  }

  /**
   * How many installations the authorization path reads, at most: a member
   * reaching more picks among the first ones GitHub lists.
   */
  public static readonly MAX_INSTALLATIONS = 20;

  /**
   * The App's install page and its user authorization page, sharing one
   * state bound to this member and project: whichever is opened uses it.
   */
  async installLink(
    projectId: number,
    userId: string,
  ): Promise<GitHubInstallLink> {
    const app = await this.apps.require();
    const state = await this.states.issue({
      purpose: "install",
      userId,
      projectId,
    });
    return {
      url: `${this.apps.installUrl(app.slug)}?state=${encodeURIComponent(state)}`,
      authorizeUrl: this.apps.authorizeUrl(app.clientId, state),
    };
  }

  /**
   * GitHub's return to `/github/connect` after an install.
   */
  async callback(
    user: UserAccountToken,
    body: GitHubConnectCallbackBody,
  ): Promise<GitHubConnectCallbackResult> {
    const state = await this.states.claim(body.state, {
      purpose: ["install", "account-install"],
      userId: user.id,
    });
    const projectId = state.projectId;
    if (projectId === undefined) {
      throw new BadRequestError(
        "This GitHub link has expired or was already used. Start again from Lore.",
      );
    }
    if (state.purpose === "account-install") {
      // An account install (#Q4970): accounts, no connection.
      const project = await this.requireEditor(
        projectId,
        user.id,
        GitHubCodeAccounts.PERMISSION,
      );
      return await this.codeAccounts.completeInstall(user, {
        projectId,
        projectSlug: project.slug ?? String(projectId),
        ...(body.code ? { code: body.code } : {}),
        ...(body.installationId ? { installationId: body.installationId } : {}),
        ...(body.setupAction ? { setupAction: body.setupAction } : {}),
      });
    }
    const project = await this.requireEditor(projectId, user.id);
    const base = { projectId, projectSlug: project.slug ?? String(projectId) };

    // An organization member who is not its owner only requests the
    // install: GitHub comes back with no installation, and nothing is kept.
    if (body.setupAction === "request") {
      return { outcome: "requested", ...base };
    }
    if (!body.installationId && !body.code) {
      // A cancelled or refused authorization (#Q4651) comes back with an
      // `error` and nothing else: the state is spent, nothing is kept.
      throw new BadRequestError(
        "GitHub sent nothing back: the authorization was cancelled. Start again from Lore.",
      );
    }
    if (!body.installationId) {
      // The authorization page's return: the App is installed already.
      return await this.authorized(user, body.code!, base);
    }
    if (!body.code) {
      throw new BadRequestError(
        "GitHub sent no authorization code: install again from Lore",
      );
    }
    // The user token: this request only.
    const user_ = await this.client.exchangeUserCode(body.code);
    // Reach is write: a member who only reads the repository on GitHub
    // would get, through Lore, agent jobs that push and workflows to start.
    const reachable = (
      await this.client.listUserInstallationRepositories(
        user_.token,
        body.installationId,
      )
    ).filter((repo) => repo.push === true);
    if (reachable.length === 0) {
      throw new ForbiddenError(
        "Your GitHub account can push to no repository of this installation",
      );
    }
    if (reachable.length === 1) {
      const connection = await this.attach({
        projectId,
        installationId: body.installationId,
        repositoryId: reachable[0].id,
        user,
        githubUserId: user_.userId,
        proven: true,
      });
      return { outcome: "connected", connection, ...base };
    }
    const pick = await this.states.issue({
      purpose: "pick",
      userId: user.id,
      projectId,
      installationId: body.installationId,
      repositoryIds: reachable.slice(0, 200).map((repo) => repo.id),
      ...(user_.userId ? { githubUserId: user_.userId } : {}),
    });
    return {
      outcome: "choose",
      pick,
      repositories: reachable.slice(0, 200).map((repo) => ({
        id: repo.id,
        fullName: repo.fullName,
        private: repo.private,
      })),
      ...base,
    };
  }

  /**
   * How many repositories the authorization path offers, at most, across
   * every installation it reads.
   */
  public static readonly MAX_OFFERED = 200;

  /**
   * The authorization return (#Q4651): every installation of the App the
   * member's GitHub account reaches, and in each the repositories it can
   * push to. Always offered as a choice, even a single one, each with its
   * installation, since one pick may span several: on this path the member
   * picked nothing on GitHub, and connecting the only repository their
   * account reaches would connect one they never meant (or replace the
   * project's connection with it).
   */
  protected async authorized(
    user: UserAccountToken,
    code: string,
    base: { projectId: number; projectSlug: string },
  ): Promise<GitHubConnectCallbackResult> {
    const { projectId } = base;
    // The user token: this request only.
    const user_ = await this.client.exchangeUserCode(code);
    const installations = await this.client.listUserInstallations(
      user_.token,
      ProjectRepositoryService.MAX_INSTALLATIONS,
    );
    const reachable: Array<GitHubRepository & { installationId: number }> = [];
    for (const installationId of installations) {
      if (reachable.length >= ProjectRepositoryService.MAX_OFFERED) break;
      const repos = await this.client.listUserInstallationRepositories(
        user_.token,
        installationId,
        ProjectRepositoryService.MAX_OFFERED,
      );
      for (const repo of repos) {
        if (repo.push === true) reachable.push({ ...repo, installationId });
      }
    }
    if (reachable.length === 0) {
      throw new ForbiddenError(
        installations.length === 0
          ? "The GitHub App is installed on no account your GitHub account reaches: install it from Lore"
          : "Your GitHub account can push to no repository the GitHub App is installed on",
      );
    }
    const offered = reachable.slice(0, ProjectRepositoryService.MAX_OFFERED);
    const single = new Set(offered.map((repo) => repo.installationId));
    const pick = await this.states.issue({
      purpose: "pick",
      userId: user.id,
      projectId,
      // One installation is remembered with the pick; across several, the
      // choice names its own, which attach() checks holds the repository.
      ...(single.size === 1
        ? { installationId: offered[0].installationId }
        : {}),
      repositoryIds: offered.map((repo) => repo.id),
      ...(user_.userId ? { githubUserId: user_.userId } : {}),
    });
    return {
      outcome: "choose",
      pick,
      repositories: offered.map((repo) => ({
        id: repo.id,
        fullName: repo.fullName,
        private: repo.private,
        installationId: repo.installationId,
      })),
      ...base,
    };
  }

  /**
   * Connects one repository: from the callback's choice (`pick`), or by the
   * installation of a GitHub account the project holds (the CLI's way: it
   * has no user code to prove reach with).
   */
  async connect(
    projectId: number,
    user: UserAccountToken,
    body: GitHubConnectBody,
  ): Promise<ProjectGitHubConnection> {
    if (body.pick) {
      const pick = await this.states.claim(body.pick, {
        purpose: "pick",
        userId: user.id,
        projectId,
      });
      // A pick spanning several installations (#Q4651) leaves the choice
      // to name its own: reach to the repository was proven by the user
      // token, and attach() checks with the App's token that the named
      // installation holds it.
      const installationId = pick.installationId ?? body.installationId;
      if (
        !installationId ||
        !(pick.repositoryIds ?? []).includes(body.repositoryId)
      ) {
        throw new ForbiddenError(
          "That repository was not among the ones your GitHub account reaches",
        );
      }
      return await this.attach({
        projectId,
        installationId,
        repositoryId: body.repositoryId,
        user,
        githubUserId: pick.githubUserId,
        proven: true,
      });
    }
    if (!body.installationId) {
      throw new BadRequestError(
        "Give the installation of a GitHub account this project holds, or connect from the browser",
      );
    }
    // No user code here (the CLI's way): the proof is a GitHub account of
    // that installation this project holds, its own or lent (#Q4970).
    return await this.attach({
      projectId,
      installationId: body.installationId,
      repositoryId: body.repositoryId,
      user,
      proven: false,
    });
  }

  async disconnect(
    projectId: number,
    user: UserAccountToken | undefined,
  ): Promise<ProjectGitHubStatus> {
    const row = await this.connectionOf(projectId);
    if (!row)
      throw new NotFoundError("This project is not connected to a repository");
    await this.rows.updateById(row.id, {
      disconnectedAt: this.dateTime.nowISOString(),
      disconnectReason: "member",
    });
    // No token minted for the repository outlives its connection here.
    if (row.installationId !== undefined) {
      this.tokens.forget(row.installationId);
    }
    this.ended(row);
    await this.audits.github.logSuccess("disconnect", {
      ...this.audits.actor(user),
      ...this.audits.scope(projectId),
      resourceType: `${row.codeProvider}-repository`,
      resourceId: String(row.repositoryId),
      description: row.fullPath,
    });
    return await this.status(projectId);
  }

  // ---- lifecycle, from GitHub's deliveries (#Q4364) ---------------------

  /**
   * The App was uninstalled or suspended: every project connected through
   * the installation is left disconnected, saying why.
   */
  async installationGone(
    installationId: number,
    reason: "uninstalled" | "suspended",
  ): Promise<number> {
    this.tokens.forget(installationId);
    const rows = await this.rows.findMany({
      where: {
        installationId: { eq: installationId },
        disconnectedAt: { isNull: true },
      },
    });
    for (const row of rows) await this.markGone(row, reason);
    return rows.length;
  }

  /**
   * Repositories removed from an installation.
   */
  async repositoriesRemoved(
    installationId: number,
    repositoryIds: number[],
  ): Promise<number> {
    if (repositoryIds.length === 0) return 0;
    this.tokens.forget(installationId);
    const rows = await this.rows.findMany({
      where: {
        installationId: { eq: installationId },
        repositoryId: { inArray: repositoryIds },
        disconnectedAt: { isNull: true },
      },
    });
    for (const row of rows) await this.markGone(row, "removed");
    return rows.length;
  }

  /**
   * A repository renamed or transferred: its names follow, the link with it.
   */
  async repositoryRenamed(
    key: RepositoryKey,
    next: { owner: string; name: string; defaultBranch?: string },
  ): Promise<boolean> {
    const [row] = await this.rows.findMany({
      where: this.keyWhere(key),
      limit: 1,
    });
    if (!row) return false;
    const before = row.fullPath;
    const after = `${next.owner}/${next.name}`;
    const formerNames =
      before.toLowerCase() === after.toLowerCase()
        ? (row.formerNames ?? [])
        : [before, ...(row.formerNames ?? []).filter((it) => it !== before)]
            .filter((it) => it.toLowerCase() !== after.toLowerCase())
            .slice(0, 10);
    await this.rows.updateById(row.id, {
      owner: next.owner,
      name: next.name,
      fullPath: after,
      ...(next.defaultBranch ? { defaultBranch: next.defaultBranch } : {}),
      formerNames,
    });
    if (!row.disconnectedAt) {
      await this.projects.updateById(row.projectId, {
        repositoryUrl: `${row.baseUrl}/${after}`,
        repositoryProvider: row.codeProvider,
      });
    }
    return true;
  }

  /**
   * Whether `owner/name` (a GitLab `fullPath`) names this row's repository,
   * now or before a rename (#Q4367).
   */
  names(row: ProjectRepository, fullName: string): boolean {
    const wanted = fullName.toLowerCase();
    return (
      row.fullPath.toLowerCase() === wanted ||
      (row.formerNames ?? []).some((it) => it.toLowerCase() === wanted)
    );
  }

  /**
   * Whether a recorded URL may be a pull request on some forge Lore knows:
   * GitHub's `/pull/<n>` or GitLab's `/-/merge_requests/<iid>`. A cheap test
   * that spares a read when nothing recorded is one.
   */
  looksLikePullRequest(url: string): boolean {
    return /\/pull\/\d+|\/-\/merge_requests\/\d+/.test(url);
  }

  /**
   * The number of the pull request (a GitLab merge request's `iid`) a
   * recorded URL names on this row's repository, now or under a former
   * name, or undefined (#E208): a URL of another forge, host or repository
   * names nothing here, whatever its number.
   */
  pullRequestNumberOf(row: ProjectRepository, raw: string): number | undefined {
    const url = raw.trim();
    if (row.codeProvider === "github") {
      const match =
        /^https?:\/\/(?:www\.)?github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(
          url,
        );
      return match && this.names(row, match[1]) ? Number(match[2]) : undefined;
    }
    const base = `${row.baseUrl.replace(/\/+$/, "")}/`;
    if (!url.toLowerCase().startsWith(base.toLowerCase())) return undefined;
    const match = /^(.+?)\/-\/merge_requests\/(\d+)(?:[/?#]|$)/.exec(
      url.slice(base.length),
    );
    return match && this.names(row, match[1]) ? Number(match[2]) : undefined;
  }

  /**
   * A read-only installation token for a connected project: Lore's own
   * reads (the backfill, an author's permission).
   */
  async readToken(row: ProjectRepository): Promise<string> {
    return (
      await this.tokens.installationToken({
        installationId: this.installationOf(row),
        repositoryId: row.repositoryId,
        permissions: GitHubTokenService.READ,
      })
    ).token;
  }

  // ---- internals ---------------------------------------------------------

  /**
   * Writes the connection, after the App's own check that the installation
   * holds the repository, through the project's GitHub account for the
   * installation (#Q4970): the one it holds, or, when the member proved
   * reach with a user code (`proven`), one created here.
   */
  protected async attach(input: {
    projectId: number;
    installationId: number;
    repositoryId: number;
    user: UserAccountToken;
    githubUserId?: number;
    proven: boolean;
  }): Promise<ProjectGitHubConnection> {
    await this.requireEditor(input.projectId, input.user.id);
    // Refused before any call to GitHub when nothing proves reach.
    if (!input.proven) await this.codeAccounts.accountFor(input);
    const token = await this.tokens.installationToken({
      installationId: input.installationId,
      repositoryId: input.repositoryId,
      permissions: GitHubTokenService.READ,
    });
    let repository: GitHubRepository;
    try {
      repository = await this.client.getRepository(
        token.token,
        input.repositoryId,
      );
    } catch {
      throw new ForbiddenError(
        "The GitHub App's installation does not hold that repository",
      );
    }

    const key = this.githubKey(repository.id);
    const holders = await this.rows.findMany({
      where: this.keyWhere(key),
    });
    const elsewhere = holders.find(
      (row) => row.projectId !== input.projectId && !row.disconnectedAt,
    );
    if (elsewhere) {
      throw new ConflictError(
        `${repository.fullName} is already connected to another Lore project: a repository belongs to one project, so a webhook never has to guess which project a #Q reference means. Disconnect it there first.`,
      );
    }
    const account = await this.codeAccounts.accountFor({
      projectId: input.projectId,
      installationId: input.installationId,
      user: input.user,
      proven: input.proven,
      accountLogin: repository.owner,
    });
    // A disconnected row of another project, and this project's own row
    // whatever it holds, make way for the new one.
    await this.makeWay(input.projectId, key);
    let row: ProjectRepository;
    try {
      row = await this.rows.create({
        id: crypto.randomUUID(),
        projectId: input.projectId,
        installationId: input.installationId,
        codeAccountId: account.id,
        codeProvider: "github",
        baseUrl: GITHUB_BASE_URL,
        repositoryId: repository.id,
        owner: repository.owner,
        name: repository.name,
        fullPath: repository.fullName,
        defaultBranch: repository.defaultBranch,
        connectedBy: input.user.id,
        ...(input.githubUserId
          ? { connectedByGithubId: input.githubUserId }
          : {}),
        connectedAt: this.dateTime.nowISOString(),
      });
    } catch {
      throw new ConflictError(
        `${repository.fullName} was just connected to another Lore project`,
      );
    }
    await this.projects.updateById(input.projectId, {
      repositoryUrl: `${GITHUB_BASE_URL}/${repository.fullName}`,
      repositoryProvider: "github",
    });
    // What follows a connect (the backfill of #Q4367), after the answer and
    // best effort: a listener registers, since the state service reads
    // connections through this one.
    for (const listener of this.connectedListeners) {
      this.background.defer(async () => {
        await this.bestEffort.run("github connected", () => listener(row));
      });
    }
    await this.audits.github.logSuccess("connect", {
      ...this.audits.actor(input.user),
      ...this.audits.scope(input.projectId),
      resourceType: "github-repository",
      resourceId: String(repository.id),
      description: repository.fullName,
    });
    return await this.resource(row);
  }

  protected async markGone(
    row: ProjectRepository,
    reason: "uninstalled" | "suspended" | "removed" | "unlent" | "revoked",
  ): Promise<void> {
    await this.rows.updateById(row.id, {
      disconnectedAt: this.dateTime.nowISOString(),
      disconnectReason: reason,
    });
    await this.audits.github.logSuccess("disconnect", {
      ...this.audits.scope(row.projectId),
      severity: "warning",
      resourceType: "github-repository",
      resourceId: String(row.repositoryId),
      description: row.fullPath,
      metadata: { reason },
    });
  }

  protected async requireEditor(
    projectId: number,
    userId: string,
    permission = ProjectRepositoryService.PERMISSION,
  ): Promise<{ slug?: string }> {
    const [project] = await this.projects.findMany({
      where: { id: { eq: projectId } },
      limit: 1,
    });
    if (!project) throw new NotFoundError("Project not found");
    if (!(await this.security.holds(projectId, userId, permission))) {
      throw new ForbiddenError(
        `Connecting GitHub needs ${permission} in this project`,
      );
    }
    return { slug: project.slug ?? undefined };
  }

  protected async rowOf(
    projectId: number,
  ): Promise<ProjectRepository | undefined> {
    const [row] = await this.rows.findMany({
      where: { projectId: { eq: projectId } },
      limit: 1,
    });
    return row;
  }

  public async resource(
    row: ProjectRepository,
  ): Promise<ProjectGitHubConnection> {
    let connectedBy: ProjectGitHubConnection["connectedBy"];
    if (row.connectedBy) {
      const [user] = await this.users.findMany({
        where: { id: { eq: row.connectedBy } },
        limit: 1,
      });
      connectedBy = {
        id: row.connectedBy,
        ...(user ? { name: displayName(user) } : {}),
      };
    }
    const fullName = row.fullPath;
    return {
      repositoryId: row.repositoryId,
      ...(row.installationId !== undefined
        ? { installationId: row.installationId }
        : {}),
      ...(row.codeAccountId ? { codeAccountId: row.codeAccountId } : {}),
      codeProvider: row.codeProvider,
      baseUrl: row.baseUrl,
      fullPath: row.fullPath,
      owner: row.owner,
      name: row.name,
      fullName,
      url: `${row.baseUrl}/${fullName}`,
      defaultBranch: row.defaultBranch,
      connected: !row.disconnectedAt,
      connectedAt: row.connectedAt,
      ...(row.disconnectedAt ? { disconnectedAt: row.disconnectedAt } : {}),
      ...(row.disconnectReason
        ? { disconnectReason: row.disconnectReason }
        : {}),
      ...(connectedBy ? { connectedBy } : {}),
    };
  }
}
