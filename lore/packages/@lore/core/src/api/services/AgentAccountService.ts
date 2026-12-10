import { $inject } from "alepha";
import { RankService } from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, sql } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { agentAccountProjects } from "../entities/agentAccountProjects.ts";
import { type AgentAccount, agentAccounts } from "../entities/agentAccounts.ts";
import { projects } from "../entities/projects.ts";
import type { AgentAccountMoveResult } from "../schemas/agentAccountMoveResultSchema.ts";
import type {
  AgentAccountResource,
  CreateAgentAccountBody,
} from "../schemas/agentAccountResourceSchema.ts";
import {
  AGENT_ACCOUNT_KIND_SPECS,
  AGENT_IDS,
  type AgentAccountKind,
  agentSpecOf,
} from "../schemas/agentRegistry.ts";
import { AgentAccountProjectEvents } from "./AgentAccountProjectEvents.ts";
import { CredentialSealService } from "./CredentialSealService.ts";
import { GuardedBatch } from "./GuardedBatch.ts";
import { ProjectEvents } from "./ProjectEvents.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";
import { SourceRepository } from "./SourceRepository.ts";

/**
 * Agent accounts (#Q4635, epic #E187): what an agent CLI signs in with on an
 * Agent host, held by Lore. A project owns N and may lend them.
 *
 * ## The secret goes one way
 *
 * It arrives in a create's body, is sealed under {@link PURPOSE} and stored.
 * Nothing here answers it: {@link toResources} builds every read field by
 * field, the events carry the name and kind, and the audit nothing more. The
 * one way back out is {@link credentialOf}, which the job spec a host pulls
 * calls (#Q4636).
 *
 * ## Who may do what
 *
 * `agent_account:read` in a project lists its accounts, its own and the ones
 * lent to it. `agent_account:manage` in the account's home project creates,
 * renames, revokes and deletes it; lending needs it in the borrower too,
 * since a loan hands the token to the borrower's jobs. Either side ends a
 * loan.
 */
export class AgentAccountService {
  /**
   * The seal label of an account's secret: its own key space, so a
   * ciphertext moved from another sealed column fails to open.
   */
  public static readonly PURPOSE = "lore:agent-accounts:v1";

  /**
   * Injected so the events this service records are in the catalog.
   */
  protected readonly eventDefinitions = $inject(AgentAccountProjectEvents);
  protected readonly accounts = $repository(agentAccounts);
  protected readonly sources = $inject(SourceRepository.of(agentAccounts));
  protected readonly loans = $repository(agentAccountProjects);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly ranks = $inject(RankService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly atomic = $inject(GuardedBatch);
  protected readonly projectEvents = $inject(ProjectEvents);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * A new account in its home project, with `agent_account.created`. A name
   * is unique in its home project.
   */
  public async create(
    projectId: number,
    body: CreateAgentAccountBody,
    user: UserAccountToken,
  ): Promise<AgentAccountResource> {
    const secret = body.secret.trim();
    // What Bay passes to an agent (`accountValuePattern`): printable ASCII
    // with no space and no quote or backslash, which a JSON log would escape
    // past the redaction.
    if (!/^[\x21-\x7e]{16,4096}$/.test(secret) || /["\\]/.test(secret)) {
      throw new BadRequestError(
        "A token or key is 16 to 4096 printable characters, with no space, quote or backslash",
      );
    }
    const agent = AGENT_ACCOUNT_KIND_SPECS[body.kind].agent;
    if (body.agent && body.agent !== agent) {
      throw new BadRequestError(
        `A ${body.kind} account signs in ${agent}, not ${body.agent}`,
      );
    }
    const name = body.name.trim();
    await this.assertNameFree(projectId, name);
    const project = await this.projects.getById(projectId);
    const account = await this.sources.sourceCreate(
      {
        projectId,
        name,
        agent,
        kind: body.kind,
        secret: await this.seal.seal(secret, AgentAccountService.PURPOSE),
        secretKeyVersion: CredentialSealService.KEY_VERSION,
        hint: secret.slice(-4),
        createdBy: user.id,
      },
      { projectId: { eq: projectId }, name: { eq: name } },
      {
        projectId,
        name: "agent_account.created",
        subjectId: name,
        actorId: user.id,
        fields: this.eventFields(project, name, body.kind, user.id),
      },
    );
    const [resource] = await this.toResources([account], projectId);
    return resource!;
  }

  /**
   * The accounts a project may run jobs with: its own, then the ones lent to
   * it, newest first in each.
   */
  public async list(projectId: number): Promise<AgentAccountResource[]> {
    const own = await this.accounts.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    const lent = loans.length
      ? await this.accounts.findMany({
          where: { id: { inArray: loans.map((loan) => loan.accountId) } },
        })
      : [];
    const ordered = loans.flatMap((loan) => {
      const account = lent.find((row) => row.id === loan.accountId);
      return account ? [account] : [];
    });
    return this.toResources([...own, ...ordered], projectId);
  }

  /**
   * One account this project holds or borrows, by id or by name (its own
   * first, then a borrowed one); 404 otherwise.
   */
  public async find(projectId: number, ref: string): Promise<AgentAccount> {
    const isId = /^[0-9a-f-]{36}$/i.test(ref);
    const own = await this.accounts.findOne({
      where: {
        projectId: { eq: projectId },
        ...(isId ? { id: { eq: ref } } : { name: { eq: ref } }),
      },
    });
    if (own) return own;
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
    });
    const ids = loans
      .map((loan) => loan.accountId)
      .filter((id) => !isId || id === ref);
    if (ids.length) {
      const lent = await this.accounts.findOne({
        where: {
          id: { inArray: ids },
          ...(isId ? {} : { name: { eq: ref } }),
        },
      });
      if (lent) return lent;
    }
    throw new NotFoundError(
      isId
        ? "Agent account not found"
        : `No agent account "${ref}" in this project: it was renamed, deleted or is no longer lent here. Pick another one, or add one in Settings > Accounts`,
    );
  }

  /**
   * Renames an account of this, its home, project.
   */
  public async rename(
    projectId: number,
    ref: string,
    name: string,
  ): Promise<AgentAccountResource> {
    const account = await this.ownOf(projectId, ref);
    const next = name.trim();
    if (next !== account.name) {
      await this.assertNameFree(projectId, next);
      await this.accounts.updateById(account.id, { name: next });
    }
    const [resource] = await this.toResources(
      [await this.accounts.getById(account.id)],
      projectId,
    );
    return resource!;
  }

  /**
   * Revokes an account: kept as a record, never usable again. Jobs that would
   * use it fail from then on (#Q4636). `agent_account.revoked`, once.
   */
  public async revoke(
    projectId: number,
    ref: string,
    user: UserAccountToken,
  ): Promise<AgentAccountResource> {
    const account = await this.ownOf(projectId, ref);
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is already revoked`);
    }
    const project = await this.projects.getById(projectId);
    const revoked = await this.sources.sourceUpdate(
      { id: { eq: account.id }, revokedAt: { isNull: true } },
      { revokedAt: this.dateTime.nowISOString() },
      {
        projectId,
        name: "agent_account.revoked",
        subjectId: account.name,
        actorId: user.id,
        resourceId: account.id,
        fields: this.eventFields(project, account.name, account.kind, user.id),
      },
    );
    const [resource] = await this.toResources([revoked], projectId);
    return resource!;
  }

  /**
   * Deletes an account and its loans, with `agent_account.deleted` in the
   * same batch. Jobs that ran with it keep its name (#Q4636).
   */
  public async delete(
    projectId: number,
    ref: string,
    user: UserAccountToken,
  ): Promise<void> {
    const account = await this.ownOf(projectId, ref);
    const project = await this.projects.getById(projectId);
    const event = await this.projectEvents.emit({
      projectId,
      name: "agent_account.deleted",
      subjectId: account.name,
      actorId: user.id,
      fields: this.eventFields(project, account.name, account.kind, user.id),
    });
    await this.atomic.guarded(
      sql`EXISTS (SELECT 1 FROM agent_accounts WHERE id = ${account.id})`,
      [
        this.loans.deleteStatement({ accountId: { eq: account.id } }),
        this.accounts.deleteStatement({ id: { eq: account.id } }),
        ...event.statements,
      ],
    );
    await event.committed();
  }

  /**
   * Lends an account of this, its home, project to another. Takes
   * `agent_account:manage` here (the caller's gate) and in the borrower.
   */
  public async lend(
    projectId: number,
    ref: string,
    borrowerId: number,
    user: UserAccountToken,
  ): Promise<AgentAccountResource> {
    const account = await this.ownOf(projectId, ref);
    if (borrowerId === projectId) {
      throw new BadRequestError("A project holds its own accounts already");
    }
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is revoked`);
    }
    // ⚠️ ranks: imperative. A loan hands the token to the borrower's jobs:
    // the borrower's rank is asked too, of a project the path does not name.
    await this.ranks.assert(
      await this.projectSecurity.organizationIdOf(borrowerId),
      "agent_account:manage",
      user,
    );
    const existing = await this.loans.findOne({
      where: { accountId: { eq: account.id }, projectId: { eq: borrowerId } },
    });
    if (existing) {
      throw new ConflictError(`"${account.name}" is already lent there`);
    }
    await this.loans.create({
      accountId: account.id,
      projectId: borrowerId,
      createdBy: user.id,
    });
    const [resource] = await this.toResources([account], projectId);
    return resource!;
  }

  /**
   * Gives an account of this, its home, project another home (#Q4672), as a
   * host moves (#Q3280): same id, token, `lastUsedAt` and loans. Takes
   * `agent_account:manage` here (the caller's gate) and in the target. A
   * name already taken there is refused, never renamed. A loan to the
   * target ends, since the account is now its own; the home it leaves
   * has no loan of it, so it stops using it: when it was that project's
   * default, its jobs fall to its next account (`defaultFor`), a default
   * set by hand is cleared, and the answer says so. Its prompts and queued
   * runs that name the account by name fail until they name another.
   */
  public async move(
    projectId: number,
    ref: string,
    targetId: number,
    user: UserAccountToken,
  ): Promise<AgentAccountMoveResult> {
    const account = await this.ownOf(projectId, ref);
    if (targetId === projectId) {
      throw new BadRequestError("The account is already in this project");
    }
    const target = await this.projects.findById(targetId);
    if (!target) {
      throw new BadRequestError("No such project");
    }
    // ⚠️ ranks: imperative. The target is a project the path does not name.
    await this.ranks.assert(
      await this.projectSecurity.organizationIdOf(targetId),
      "agent_account:manage",
      user,
    );
    const clash = await this.accounts.findOne({
      where: { projectId: { eq: targetId }, name: { eq: account.name } },
    });
    if (clash) {
      throw new ConflictError(
        `${target.title} already has an agent account named "${account.name}": rename one of them first`,
      );
    }
    const from = await this.projects.getById(projectId);
    // Set by hand or the oldest usable one: either way, the account the
    // home's jobs ran with when they named none. A home never borrows its
    // own account, so after the move it has no loan of it to keep using.
    const wasDefault = (await this.defaultFor(projectId))?.id === account.id;
    const moved = await this.accounts.updateMany(
      { id: { eq: account.id }, projectId: { eq: projectId } },
      { projectId: targetId },
    );
    if (moved.length === 0) {
      throw new ConflictError(
        "The account changed project meanwhile; read it again",
      );
    }
    await this.loans.deleteMany({
      accountId: { eq: account.id },
      projectId: { eq: targetId },
    });
    // A default set by hand is cleared: kept, it would come back silently
    // the day the account is lent to its old home again.
    if (from.defaultAgentAccountId === account.id) {
      await this.projects.updateById(projectId, {
        defaultAgentAccountId: null as never,
      });
    }
    const [resource] = await this.toResources(
      [await this.accounts.getById(account.id)],
      targetId,
    );
    return {
      account: resource!,
      from: {
        id: from.id,
        title: from.title,
        ...(from.slug ? { slug: from.slug } : {}),
      },
      wasDefault,
    };
  }

  /**
   * Ends a loan, from either side: `agent_account:manage` in the home or in
   * the borrower.
   */
  public async unlend(
    accountId: string,
    borrowerId: number,
    user: UserAccountToken,
  ): Promise<void> {
    const account = await this.accounts.findById(accountId);
    const loan = account
      ? await this.loans.findOne({
          where: {
            accountId: { eq: accountId },
            projectId: { eq: borrowerId },
          },
        })
      : undefined;
    if (!account || !loan) {
      throw new NotFoundError("Agent account not lent to this project");
    }
    // ⚠️ ranks: imperative, an OR a middleware cannot express.
    const mayHere = await this.ranks.can(
      await this.projectSecurity.organizationIdOf(borrowerId),
      "agent_account:manage",
      user,
    );
    const mayHome =
      !mayHere &&
      (await this.ranks.can(
        await this.projectSecurity.organizationIdOf(account.projectId),
        "agent_account:manage",
        user,
      ));
    if (!mayHere && !mayHome) {
      throw new ForbiddenError(
        "Ending a loan needs agent_account:manage in the borrowing project or in the account's home",
      );
    }
    await this.loans.deleteById(loan.id);
    // A default the borrower no longer holds is no default (#Q4914): its
    // jobs fall to its next account, never to a stale id.
    await this.projects.updateMany(
      {
        id: { eq: borrowerId },
        defaultAgentAccountId: { eq: accountId },
      },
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
    const own = await this.accounts.findMany({
      where: { projectId: { eq: projectId }, revokedAt: { isNull: true } },
    });
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
    });
    const lent = loans.length
      ? await this.accounts.findMany({
          where: {
            id: { inArray: loans.map((loan) => loan.accountId) },
            revokedAt: { isNull: true },
          },
        })
      : [];
    return [
      ...own.map((account) => ({
        account,
        addedAt: String(account.createdAt),
      })),
      ...lent.map((account) => ({
        account,
        addedAt: String(
          loans.find((loan) => loan.accountId === account.id)!.createdAt,
        ),
      })),
    ].sort((a, b) => Date.parse(a.addedAt) - Date.parse(b.addedAt));
  }

  /**
   * The project's default account (#Q4636): the one set by hand while it is
   * usable, else the oldest usable one, so a project that has one always has
   * a default. Undefined with none.
   */
  public async defaultFor(
    projectId: number,
  ): Promise<AgentAccount | undefined> {
    const usable = await this.usable(projectId);
    if (!usable.length) return undefined;
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return (
      usable.find((it) => it.account.id === project?.defaultAgentAccountId)
        ?.account ?? usable[0]!.account
    );
  }

  /**
   * Makes an account the project's default: one of its own or lent ones,
   * not revoked.
   */
  public async setDefault(
    projectId: number,
    ref: string,
  ): Promise<AgentAccountResource> {
    const account = await this.find(projectId, ref);
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is revoked`);
    }
    // Exclusive with a host agent default (#Q4914).
    await this.projects.updateById(projectId, {
      defaultAgentAccountId: account.id,
      defaultAgent: null as never,
    });
    const [resource] = await this.toResources([account], projectId);
    return resource!;
  }

  /**
   * The host-signed-in agent the project defaults to (#Q4914), `claude`,
   * `copilot` or `antigravity`, run on the host's own sign-in; undefined
   * when its default is an account (or none is set).
   */
  public async defaultAgentOf(projectId: number): Promise<string | undefined> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return project?.defaultAgent ?? undefined;
  }

  /**
   * Makes a host-signed-in agent, `<Agent> (host)`, the project's default
   * (#Q4914): runs that name neither an account nor an agent take it on
   * their Agent host's own sign-in, and no account reads as the default.
   * The saved default account id is kept: a chat agent, which runs on an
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
    return agent;
  }

  /**
   * Why a job's account cannot run it now (#Q4636), or undefined when it
   * can: deleted, revoked, or no longer lent to the job's project. The job
   * fails with this reason rather than switching to another account.
   */
  public async refusalFor(
    projectId: number,
    ref: { id: string; name: string },
  ): Promise<string | undefined> {
    const account = await this.accounts.findById(ref.id);
    if (!account) {
      return `The agent account "${ref.name}" was deleted: pick another one, or add one in Settings > Accounts`;
    }
    if (account.revokedAt) {
      return `The agent account "${account.name}" is revoked: pick another one, or add one in Settings > Accounts`;
    }
    if (account.projectId !== projectId) {
      const loan = await this.loans.findOne({
        where: { accountId: { eq: account.id }, projectId: { eq: projectId } },
      });
      if (!loan) {
        return `The agent account "${account.name}" is no longer lent to this project`;
      }
    }
    return undefined;
  }

  /**
   * One account by id, whatever its project: the job spec's, once
   * `refusalFor` said the job may use it.
   */
  public async get(id: string): Promise<AgentAccount> {
    return this.accounts.getById(id);
  }

  /**
   * Stamps an account's last use: a job pulled its spec with it.
   */
  public async touch(accountId: string): Promise<void> {
    await this.accounts.updateById(accountId, {
      lastUsedAt: this.dateTime.nowISOString(),
    });
  }

  /**
   * The credential a job runs with: the variable it reaches the agent in and
   * its value, opened from its seal. Only the job spec a host pulls calls it
   * (#Q4636); nothing else may hold the cleartext.
   */
  public async credentialOf(
    account: AgentAccount,
  ): Promise<{ env: string; value: string }> {
    return {
      env: AGENT_ACCOUNT_KIND_SPECS[account.kind].env,
      value: await this.seal.open(account.secret, AgentAccountService.PURPOSE),
    };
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

  protected async assertNameFree(projectId: number, name: string) {
    const taken = await this.accounts.findOne({
      where: { projectId: { eq: projectId }, name: { eq: name } },
    });
    if (taken) {
      throw new ConflictError(`An agent account is already named "${name}"`);
    }
  }

  protected eventFields(
    project: { id: number; title: string; slug?: string | null },
    name: string,
    kind: AgentAccountKind,
    actorId: string,
  ): Record<string, unknown> {
    return {
      project: project.title,
      title: name,
      account: name,
      kind,
      actor_id: actorId,
      url: `/${project.slug || `project-${project.id}`}/settings/agent-accounts`,
    };
  }

  /**
   * What a member of `projectId` reads of each account: field by field,
   * never the secret.
   */
  public async toResources(
    rows: AgentAccount[],
    projectId: number,
  ): Promise<AgentAccountResource[]> {
    if (rows.length === 0) return [];
    const homeIds = [...new Set(rows.map((row) => row.projectId))];
    const own = rows.filter((row) => row.projectId === projectId);
    const loans = own.length
      ? await this.loans.findMany({
          where: { accountId: { inArray: own.map((row) => row.id) } },
        })
      : [];
    const projectIds = [
      ...new Set([...homeIds, ...loans.map((loan) => loan.projectId)]),
    ];
    const known = await this.projects.findMany({
      where: { id: { inArray: projectIds } },
      columns: ["id", "title", "slug"],
    });
    const creatorIds = [
      ...new Set(rows.flatMap((row) => (row.createdBy ? [row.createdBy] : []))),
    ];
    const creators = creatorIds.length
      ? await this.users.findMany({
          where: { id: { inArray: creatorIds } },
          columns: ["id", "username", "firstName"],
        })
      : [];
    // No account is the default while a host agent is (#Q4914).
    const defaultId = (await this.defaultAgentOf(projectId))
      ? undefined
      : (await this.defaultFor(projectId))?.id;
    const ref = (id: number) => {
      const project = known.find((row) => row.id === id);
      return {
        id,
        title: project?.title ?? "",
        ...(project?.slug ? { slug: project.slug } : {}),
      };
    };
    return rows.map((row) => {
      const creator = creators.find((user) => user.id === row.createdBy);
      const name = creator?.firstName ?? creator?.username ?? undefined;
      return {
        id: row.id,
        name: row.name,
        agent: row.agent,
        kind: row.kind,
        hint: row.hint,
        createdAt: String(row.createdAt),
        ...(row.createdBy
          ? { createdBy: { id: row.createdBy, ...(name ? { name } : {}) } }
          : {}),
        ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
        ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}),
        home: ref(row.projectId),
        isHome: row.projectId === projectId,
        isDefault: defaultId === row.id,
        ...(row.projectId === projectId
          ? {
              lentTo: loans
                .filter((loan) => loan.accountId === row.id)
                .map((loan) => ref(loan.projectId)),
            }
          : {}),
      };
    });
  }
}
