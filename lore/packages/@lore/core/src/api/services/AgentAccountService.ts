import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import {
  type AccountProject,
  accountProjects,
} from "../entities/accountProjects.ts";
import { type Account, accounts } from "../entities/accounts.ts";
import { projects } from "../entities/projects.ts";
import type { AgentAccount } from "../schemas/agentAccount.ts";
import type { AgentAccountMoveResult } from "../schemas/agentAccountMoveResultSchema.ts";
import type {
  AgentAccountResource,
  CreateAgentAccountBody,
} from "../schemas/agentAccountResourceSchema.ts";
import {
  AGENT_ACCOUNT_AGENTS,
  AGENT_ACCOUNT_KIND_SPECS,
  AGENT_IDS,
  type AgentAccountAgent,
  type AgentAccountKind,
  agentSpecOf,
} from "../schemas/agentRegistry.ts";
import { AccountService } from "./AccountService.ts";
import { AgentAccountBackfill } from "./AgentAccountBackfill.ts";
import { AgentAccountProviders } from "./AgentAccountProviders.ts";
import { ProjectCacheSync } from "./ProjectCacheSync.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Agent accounts (#Q4635, epic #E187): what an agent CLI signs in with on an
 * Agent host, held by Lore. Since #Q4960 (epic #E206) they are rows of
 * `accounts`, of provider `claude` or `copilot`, serving `agent`; this
 * service is what the agent features read them through, in the shape they
 * had, so the jobs, prompts, chat and the Agent Accounts screen work as
 * before. Every write goes through `AccountService`: nothing is written to
 * `agent_accounts` any more, which `AgentAccountBackfill` copies from, once
 * per process, before the first read.
 *
 * ## The secret goes one way
 *
 * It arrives in a create's body and `AccountService` seals it. Nothing here
 * answers it: {@link toResources} builds every read field by field. The one
 * way back out is
 * {@link credentialOf}, which the job spec a host pulls calls (#Q4636).
 *
 * ## Defaults (#Q4914)
 *
 * A project's default account is the one its row in `account_projects`
 * marks `defaultFor: ["agent"]`, else the oldest usable one. A host agent
 * set as default (`projects.defaultAgent`, `<Agent> (host)`) wins wherever
 * a host agent can run; setting an account as default clears it, and
 * setting it keeps the account's mark, which bots still use.
 *
 * `projects.defaultAgentAccountId` is no longer how a default resolves. It
 * is still written beside the mark and cleared where it was, because one
 * rule reads it (#Q4879, `AgentJobService.hasZeroAccounts`): a project
 * whose default account was deleted must fail its unnamed runs, never fall
 * back to the host's sign-in.
 */
export class AgentAccountService {
  /**
   * The capability every agent account serves.
   */
  public static readonly CAPABILITY = "agent";

  protected readonly providers = $inject(AgentAccountProviders);
  protected readonly service = $inject(AccountService);
  protected readonly backfill = $inject(AgentAccountBackfill);
  protected readonly accounts = $repository(accounts);
  protected readonly links = $repository(accountProjects);
  protected readonly projects = $repository(projects);
  protected readonly cacheSync = $inject(ProjectCacheSync);

  /**
   * A new account in its home project (`AccountService` raises `account.created`). A name
   * is unique in its home project, among all of its accounts.
   */
  public async create(
    projectId: number,
    body: CreateAgentAccountBody,
    user: UserAccountToken,
  ): Promise<AgentAccountResource> {
    await this.backfill.ensure();
    const agent = AGENT_ACCOUNT_KIND_SPECS[body.kind].agent;
    if (body.agent && body.agent !== agent) {
      throw new BadRequestError(
        `A ${body.kind} account signs in ${agent}, not ${body.agent}`,
      );
    }
    const created = await this.service.create(
      projectId,
      {
        name: body.name,
        provider: agent,
        capabilities: [AgentAccountService.CAPABILITY],
        config: { kind: body.kind },
        secret: body.secret,
      },
      user,
    );
    // `account.created` is `AccountService`'s, for every provider (#Q5082).
    return this.resourceOf(await this.get(created.id), projectId);
  }

  /**
   * The accounts a project may run jobs with: its own, then the ones lent to
   * it, newest first in each. `hostDefault` is the project's host-agent
   * default when the caller has read it already; left out, it is read
   * through the project cache.
   */
  public async list(
    projectId: number,
    options: { hostDefault?: { agent: string | undefined } } = {},
  ): Promise<AgentAccountResource[]> {
    const pairs = await this.pairsOf(projectId);
    const own = pairs
      .filter(({ account }) => account.projectId === projectId)
      .sort((a, b) => this.newest(a.account.createdAt, b.account.createdAt));
    const lent = pairs
      .filter(({ account }) => account.projectId !== projectId)
      .sort((a, b) => this.newest(a.link.createdAt, b.link.createdAt));
    const ordered = [...own, ...lent];
    return this.toResources(
      ordered.map((it) => this.viewOf(it.account)),
      projectId,
      { accounts: ordered.map((it) => it.account), pairs, ...options },
    );
  }

  /**
   * One account this project holds or borrows, by id or by name (its own
   * first, then a borrowed one); 404 otherwise.
   */
  public async find(projectId: number, ref: string): Promise<AgentAccount> {
    const isId = /^[0-9a-f-]{36}$/i.test(ref);
    const pairs = await this.pairsOf(projectId);
    const match = (it: { account: Account }) =>
      isId ? it.account.id === ref : it.account.name === ref;
    const found =
      pairs.find((it) => match(it) && it.account.projectId === projectId) ??
      pairs.find(match);
    if (!found) {
      throw new NotFoundError(
        isId
          ? "Agent account not found"
          : `No agent account "${ref}" in this project: it was renamed, deleted or is no longer lent here. Pick another one, or add one in Settings > Accounts`,
      );
    }
    return this.viewOf(found.account);
  }

  /**
   * Renames an account of this, its home, project.
   */
  public async rename(
    projectId: number,
    ref: string,
    name: string,
    user: UserAccountToken,
  ): Promise<AgentAccountResource> {
    const account = await this.ownOf(projectId, ref);
    await this.service.update(projectId, account.id, { name }, user);
    return this.resourceOf(await this.get(account.id), projectId);
  }

  /**
   * Revokes an account: kept as a record, never usable again. Jobs that would
   * use it fail from then on (#Q4636). `account.revoked`, once.
   */
  public async revoke(
    projectId: number,
    ref: string,
    user: UserAccountToken,
  ): Promise<AgentAccountResource> {
    const account = await this.ownOf(projectId, ref);
    await this.service.revoke(projectId, account.id, user);
    return this.resourceOf(await this.get(account.id), projectId);
  }

  /**
   * Deletes an account and its loans, with `account.deleted`. Jobs that
   * ran with it keep its name (#Q4636).
   */
  public async delete(
    projectId: number,
    ref: string,
    user: UserAccountToken,
  ): Promise<void> {
    const account = await this.ownOf(projectId, ref);
    await this.service.delete(projectId, account.id, user);
  }

  /**
   * Lends an account of this, its home, project to another, which needs
   * `account:lend` there too (`AccountService.lend`).
   */
  public async lend(
    projectId: number,
    ref: string,
    borrowerId: number,
    user: UserAccountToken,
  ): Promise<AgentAccountResource> {
    const account = await this.ownOf(projectId, ref);
    await this.service.lend(projectId, account.id, borrowerId, user);
    return this.resourceOf(account, projectId);
  }

  /**
   * Gives an account of this, its home, project another home (#Q4672): same
   * id, token, `lastUsedAt` and loans (`AccountService.move`). The answer
   * says whether it was the home's default, set by hand or standing in:
   * its jobs fall to its next account.
   */
  public async move(
    projectId: number,
    ref: string,
    targetId: number,
    user: UserAccountToken,
  ): Promise<AgentAccountMoveResult> {
    const account = await this.ownOf(projectId, ref);
    const wasDefault = (await this.defaultFor(projectId))?.id === account.id;
    const moved = await this.service.move(
      projectId,
      account.id,
      targetId,
      user,
    );
    // A default set by hand is cleared: kept, it would come back silently
    // the day the account is lent to its old home again.
    await this.projects.updateMany(
      { id: { eq: projectId }, defaultAgentAccountId: { eq: account.id } },
      { defaultAgentAccountId: null as never },
    );
    return {
      account: await this.resourceOf(await this.get(account.id), targetId),
      from: moved.from,
      wasDefault,
    };
  }

  /**
   * Ends a loan, from either side (`AccountService.unlend`).
   */
  public async unlend(
    accountId: string,
    borrowerId: number,
    user: UserAccountToken,
  ): Promise<void> {
    await this.backfill.ensure();
    await this.service.unlend(borrowerId, accountId, borrowerId, user);
    // A default the borrower no longer holds is no default (#Q4914).
    await this.projects.updateMany(
      { id: { eq: borrowerId }, defaultAgentAccountId: { eq: accountId } },
      { defaultAgentAccountId: null as never },
    );
  }

  /**
   * The accounts a project may run jobs with right now: its own and the ones
   * lent to it, revoked ones left out, each with when it came to the project
   * (created, or lent), oldest first.
   */
  public async usable(
    projectId: number,
  ): Promise<Array<{ account: AgentAccount; addedAt: string }>> {
    await this.backfill.ensure();
    const usable = await this.service.usable(
      projectId,
      AgentAccountService.CAPABILITY,
    );
    return usable
      .filter(({ account }) => this.isAgent(account))
      .map(({ account, link }) => ({
        account: this.viewOf(account),
        addedAt: String(link.createdAt),
      }));
  }

  /**
   * The project's default account (#Q4636): the one set by hand while it is
   * usable, else the oldest usable one, so a project that has one always has
   * a default. Undefined with none.
   */
  public async defaultFor(
    projectId: number,
  ): Promise<AgentAccount | undefined> {
    const pairs = await this.pairsOf(projectId);
    const chosen = this.defaultPairFrom(pairs);
    return chosen ? this.viewOf(chosen.account) : undefined;
  }

  protected defaultPairFrom(
    pairs: ReadonlyArray<{ account: Account; link: AccountProject }>,
  ): { account: Account; link: AccountProject } | undefined {
    const usable = pairs
      .filter(
        ({ account, link }) =>
          this.isAgent(account) &&
          this.service.usableIn(account, link, AgentAccountService.CAPABILITY),
      )
      .sort(
        (a, b) =>
          Date.parse(String(a.link.createdAt)) -
          Date.parse(String(b.link.createdAt)),
      );
    return (
      usable.find((it) =>
        it.link.defaultFor.includes(AgentAccountService.CAPABILITY),
      ) ?? usable[0]
    );
  }

  /**
   * Makes an account the project's default: one of its own or lent ones,
   * not revoked. Clears a host agent default (#Q4914).
   */
  public async setDefault(
    projectId: number,
    ref: string,
  ): Promise<AgentAccountResource> {
    const account = await this.find(projectId, ref);
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is revoked`);
    }
    await this.service.setDefault(
      projectId,
      account.id,
      AgentAccountService.CAPABILITY,
    );
    await this.projects.updateById(projectId, {
      defaultAgentAccountId: account.id,
      defaultAgent: null as never,
    });
    await this.cacheSync.broadcastTableInvalidation(this.projects.tableName);
    return this.resourceOf(account, projectId);
  }

  /**
   * The host-signed-in agent the project defaults to (#Q4914), `claude`,
   * `copilot` or `antigravity`, run on the host's own sign-in; undefined
   * when its default is an account (or none is set).
   *
   * Read through the project cache (#Q5352), since every run resolves it.
   * `fresh` reads the row itself: what Settings > Accounts asks right after
   * a write another replica may have made (#Q5932).
   */
  public async defaultAgentOf(
    projectId: number,
    options: { fresh?: boolean } = {},
  ): Promise<string | undefined> {
    const project = await this.projects.findOne(
      { where: { id: { eq: projectId } } },
      options.fresh
        ? {}
        : { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    return project?.defaultAgent ?? undefined;
  }

  /**
   * Makes a host-signed-in agent, `<Agent> (host)`, the project's default
   * (#Q4914): runs that name neither an account nor an agent take it on
   * their Agent host's own sign-in, and no account reads as the default.
   * The account's `defaultFor` mark is kept: a bot, which runs on an
   * account only, still takes that one rather than whichever is oldest.
   * `setDefault` on an account ends it.
   */
  public async setDefaultAgent(
    projectId: number,
    agent: string,
  ): Promise<string> {
    if (!agentSpecOf(agent)) {
      throw new BadRequestError(
        `Unknown agent "${agent}": expected one of ${AGENT_IDS.join(", ")}`,
      );
    }
    await this.projects.updateById(projectId, {
      defaultAgent: agent,
    });
    await this.cacheSync.broadcastTableInvalidation(this.projects.tableName);
    return agent;
  }

  /**
   * Why a job's account cannot run it now (#Q4636), or undefined when it
   * can: deleted, revoked, expired, or no longer lent to the job's project.
   * The job fails with this reason rather than switching to another account.
   */
  public async refusalFor(
    projectId: number,
    ref: { id: string; name: string },
  ): Promise<string | undefined> {
    return (await this.checkFor(projectId, ref)).refusal;
  }

  /**
   * {@link refusalFor} with the account's row, read once for both.
   */
  public async checkFor(
    projectId: number,
    ref: { id: string; name: string },
  ): Promise<{ refusal?: string; account?: Account }> {
    await this.backfill.ensure();
    return this.service.checkFor(
      projectId,
      ref,
      AgentAccountService.CAPABILITY,
    );
  }

  /**
   * One account by id, whatever its project: the job spec's, once
   * `refusalFor` said the job may use it.
   */
  public async get(id: string): Promise<AgentAccount> {
    await this.backfill.ensure();
    const account = await this.service.get(id);
    if (!this.isAgent(account)) {
      throw new NotFoundError("Agent account not found");
    }
    return this.viewOf(account);
  }

  /**
   * Stamps an account's last use: a job pulled its spec with it.
   */
  public async touch(accountId: string): Promise<void> {
    await this.service.touch(accountId);
  }

  /**
   * The credential a job runs with: the variable it reaches the agent in and
   * its value, opened from its seal. Only the job spec a host pulls calls it
   * (#Q4636); nothing else may hold the cleartext.
   */
  public async credentialOf(
    account: AgentAccount,
  ): Promise<{ env: string; value: string }> {
    const value = await this.service.secretOf(
      await this.service.get(account.id),
    );
    if (!value) {
      throw new ConflictError(`The agent account "${account.name}" is revoked`);
    }
    return { env: AGENT_ACCOUNT_KIND_SPECS[account.kind].env, value };
  }

  /**
   * What a member of `projectId` reads of each account: field by field,
   * never the secret.
   */
  public async toResources(
    rows: AgentAccount[],
    projectId: number,
    options: {
      accounts?: Account[];
      pairs?: ReadonlyArray<{ account: Account; link: AccountProject }>;
      hostDefault?: { agent: string | undefined };
    } = {},
  ): Promise<AgentAccountResource[]> {
    if (rows.length === 0) return [];
    const pairs = options.pairs ?? (await this.pairsOf(projectId));
    let accountRows = options.accounts;
    if (!accountRows) {
      const byId = new Map(pairs.map((it) => [it.account.id, it.account]));
      const missingIds = rows
        .map((row) => row.id)
        .filter((id) => !byId.has(id));
      if (missingIds.length > 0) {
        const extra = await this.accounts.findMany({
          where: { id: { inArray: missingIds } },
        });
        for (const row of extra) byId.set(row.id, row);
      }
      accountRows = rows.map((row) => {
        const found = byId.get(row.id);
        if (!found) {
          throw new NotFoundError("Agent account not found");
        }
        return found;
      });
    }
    const resources = await this.service.toResources(accountRows, projectId, {
      pairs,
    });
    // No account is the default while a host agent is (#Q4914).
    const hostDefault = options.hostDefault
      ? options.hostDefault.agent
      : await this.defaultAgentOf(projectId);
    const defaultId = hostDefault
      ? undefined
      : this.defaultPairFrom(pairs)?.account.id;
    return rows.map((row) => {
      const resource = resources.find((it) => it.id === row.id)!;
      return {
        id: row.id,
        name: row.name,
        agent: row.agent,
        kind: row.kind,
        hint: row.hint,
        createdAt: row.createdAt,
        ...(resource.createdBy ? { createdBy: resource.createdBy } : {}),
        ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
        ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}),
        home: resource.home,
        isHome: resource.isHome,
        isDefault: defaultId === row.id,
        ...(resource.isHome
          ? {
              lentTo: (resource.lentTo ?? []).map((it) => ({
                id: it.id,
                title: it.title,
                ...(it.slug ? { slug: it.slug } : {}),
              })),
            }
          : {}),
      };
    });
  }

  /**
   * An account of this, its home, project, by id or name.
   */
  protected async ownOf(projectId: number, ref: string): Promise<AgentAccount> {
    const account = await this.find(projectId, ref);
    if (account.projectId !== projectId) {
      throw new ForbiddenError(
        `"${account.name}" is lent to this project: its home project manages it`,
      );
    }
    return account;
  }

  /**
   * Every agent account a project holds, with its row here.
   */
  protected async pairsOf(
    projectId: number,
  ): Promise<Array<{ account: Account; link: AccountProject }>> {
    await this.backfill.ensure();
    const links = await this.links.findMany({
      where: { projectId: { eq: projectId } },
    });
    if (links.length === 0) return [];
    const rows = await this.accounts.findMany({
      where: {
        id: { inArray: links.map((link) => link.accountId) },
        provider: { inArray: [...AGENT_ACCOUNT_AGENTS] },
      },
    });
    return links.flatMap((link) => {
      const account = rows.find((row) => row.id === link.accountId);
      return account ? [{ account, link }] : [];
    });
  }

  protected isAgent(account: Account): boolean {
    return (AGENT_ACCOUNT_AGENTS as readonly string[]).includes(
      account.provider,
    );
  }

  protected viewOf(account: Account): AgentAccount {
    return {
      id: account.id,
      projectId: account.projectId,
      createdAt: String(account.createdAt),
      ...(account.createdBy ? { createdBy: account.createdBy } : {}),
      name: account.name,
      agent: account.provider as AgentAccountAgent,
      kind: account.config.kind as AgentAccountKind,
      hint: account.hint ?? "",
      ...(account.lastUsedAt ? { lastUsedAt: account.lastUsedAt } : {}),
      ...(account.revokedAt ? { revokedAt: account.revokedAt } : {}),
    };
  }

  protected newest(a: unknown, b: unknown): number {
    return Date.parse(String(b)) - Date.parse(String(a));
  }

  protected async resourceOf(
    account: AgentAccount,
    projectId: number,
  ): Promise<AgentAccountResource> {
    const [resource] = await this.toResources([account], projectId);
    return resource!;
  }
}
