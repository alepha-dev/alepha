import { $inject } from "alepha";
import { RankService } from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DatabaseProvider } from "alepha/orm";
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
import type { AccountMoveResult } from "../schemas/accountMoveResultSchema.ts";
import type { AccountResource } from "../schemas/accountResourceSchema.ts";
import {
  ACCOUNT_NO_DEFAULT_CAPABILITIES,
  type AccountStatus,
} from "../schemas/accountStatuses.ts";
import type { CreateAccountBody } from "../schemas/createAccountBodySchema.ts";
import type { UpdateAccountBody } from "../schemas/updateAccountBodySchema.ts";
import { AccountCreditService } from "./AccountCreditService.ts";
import { AccountProjectEvents } from "./AccountProjectEvents.ts";
import {
  type AccountProvider,
  AccountProviderRegistry,
} from "./AccountProviderRegistry.ts";
import { AccountQuotaService } from "./AccountQuotaService.ts";
import {
  type AccountReference,
  AccountUsageRegistry,
} from "./AccountUsageRegistry.ts";
import { BestEffort } from "./BestEffort.ts";
import { CredentialSealService } from "./CredentialSealService.ts";
import { LoreAudits } from "./LoreAudits.ts";
import { ProjectEvents } from "./ProjectEvents.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Accounts (#E206, design folio #F1596): the external providers' credentials
 * a project holds, each serving typed capabilities, lent to other projects
 * and set as a project's default per capability.
 *
 * ## The secret goes one way
 *
 * It arrives in a create's or a rotate's body, is sealed under
 * `CredentialSealService.ACCOUNTS_PURPOSE` and stored. Nothing here answers
 * it: {@link toResources} builds every read field by field, and the audit
 * carries the name and provider. The one way back out is {@link secretOf},
 * which only the code spending it calls (a deploy, a job spec, a
 * verification).
 *
 * ## One table for home and loans
 *
 * Every account has a row in `account_projects` for its home, written with
 * it and moved with it, beside one per loan. So a project's accounts, the
 * gate on using one and its defaults all read that one table.
 *
 * ## Who may do what
 *
 * `account:read` lists a project's accounts, its own and the ones lent to
 * it. `account:manage` in the home creates, changes, rotates, revokes and
 * deletes; moving needs it in the target too. `account:lend` in BOTH
 * projects lends, since a loan hands the credential to the borrower;
 * `account:lend` on EITHER side ends one.
 */
export class AccountService {
  protected readonly accounts = $repository(accounts);
  protected readonly links = $repository(accountProjects);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly providers = $inject(AccountProviderRegistry);
  protected readonly usage = $inject(AccountUsageRegistry);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly ranks = $inject(RankService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly audits = $inject(LoreAudits);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly eventDefinitions = $inject(AccountProjectEvents);
  protected readonly projectEvents = $inject(ProjectEvents);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly credit = $inject(AccountCreditService);
  protected readonly quotas = $inject(AccountQuotaService);

  // ---------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------

  /**
   * A new account in its home project, its home row with it, audited. A
   * provider that can verify does so first: a credential it refuses is
   * stored as `invalid` with the reason, never thrown away silently.
   */
  public async create(
    projectId: number,
    body: CreateAccountBody,
    user: UserAccountToken,
    options: {
      id?: string;
      /**
       * Set by the flow that proved what the account names (the GitHub
       * OAuth callback), never from a request body: a provider with
       * `createdThrough` refuses every other create.
       */
      proven?: boolean;
    } = {},
  ): Promise<AccountResource> {
    const provider = this.providers.require(body.provider);
    if (provider.createdThrough && !options.proven) {
      throw new ForbiddenError(provider.createdThrough);
    }
    const capabilities = this.providers.capabilitiesOf(
      provider,
      body.capabilities,
    );
    const config = this.configOf(provider, body.config ?? {}, capabilities);
    const secret = this.checkSecret(provider, body.secret);
    const name = body.name.trim();
    await this.assertNameFree(projectId, name);
    await provider.checkConfig?.(config);
    const verified = await this.runVerify(provider, {
      secret,
      config,
      capabilities,
    });
    const now = this.dateTime.nowISOString();
    const sealed = secret
      ? {
          secret: await this.seal.seal(
            secret,
            CredentialSealService.ACCOUNTS_PURPOSE,
          ),
          secretKeyVersion: CredentialSealService.KEY_VERSION,
          hint: secret.slice(-4),
        }
      : {};
    // The account and its home row commit together: an account with no
    // link is one nobody can see or delete, whose name stays taken.
    const account = await this.database.transactional(async () => {
      const created = await this.accounts.create({
        ...(options.id ? { id: options.id } : {}),
        projectId,
        createdBy: user.id,
        name,
        provider: provider.id,
        capabilities,
        config: { ...config, ...verified?.config },
        ...sealed,
        status: verified?.status ?? "active",
        ...(verified?.message ? { statusMessage: verified.message } : {}),
        ...(verified?.expiresAt ? { expiresAt: verified.expiresAt } : {}),
        ...(verified ? { lastVerifiedAt: now } : {}),
      });
      await this.links.create({
        accountId: created.id,
        projectId,
        createdBy: user.id,
        defaultFor: [],
      });
      return created;
    });
    await this.audit("create", account, projectId, user);
    await this.emit("account.created", projectId, account, user.id);
    await this.readQuota(account);
    return this.resourceOf(await this.accounts.getById(account.id), projectId);
  }

  /**
   * Renames an account of this, its home, project, narrows or widens its
   * capabilities, or changes its non-secret config. Never its secret.
   * Narrowing is refused while something uses a capability it drops. A
   * widened account is checked again for what it now serves, and its loans
   * that followed every capability keep the ones they had: widening is not
   * lending. A provider's `fixedConfig` keys never change while it is used.
   */
  public async update(
    projectId: number,
    ref: string,
    body: UpdateAccountBody,
    user: UserAccountToken,
  ): Promise<AccountResource> {
    const account = await this.ownOf(projectId, ref);
    const provider = this.providers.require(account.provider);
    const patch: Partial<Account> = {};
    if (body.name !== undefined && body.name.trim() !== account.name) {
      await this.assertNameFree(projectId, body.name.trim());
      patch.name = body.name.trim();
    }
    const capabilities =
      body.capabilities !== undefined
        ? this.providers.capabilitiesOf(provider, body.capabilities)
        : account.capabilities;
    const dropped = account.capabilities.filter(
      (it) => !capabilities.includes(it),
    );
    if (dropped.length) {
      await this.assertUnused(
        account,
        (refs) => refs.filter((it) => dropped.includes(it.capability)),
        `it stops serving ${dropped.join(", ")}`,
      );
      patch.capabilities = capabilities;
    } else if (body.capabilities !== undefined) {
      patch.capabilities = capabilities;
    }
    const added = capabilities.filter(
      (it) => !account.capabilities.includes(it),
    );
    if (body.config !== undefined) {
      const locked = (provider.lockedConfig ?? []).filter(
        (key) =>
          body.config?.[key] !== undefined &&
          body.config[key] !== account.config[key],
      );
      if (locked.length) {
        throw new BadRequestError(
          `A ${provider.label} account's ${locked.join(", ")} never changes: create another account instead`,
        );
      }
      const moved = (provider.fixedConfig ?? []).filter(
        (key) =>
          body.config?.[key] !== undefined &&
          account.config[key] !== undefined &&
          body.config[key] !== account.config[key],
      );
      if (moved.length) {
        await this.assertUnused(
          account,
          (refs) => refs,
          `its ${moved.join(", ")} changes`,
        );
      }
      patch.config = this.configOf(
        provider,
        { ...account.config, ...body.config },
        capabilities,
      );
      await provider.checkConfig?.(patch.config);
    }
    // The account, the defaults it no longer serves and its loans commit
    // together; the provider's check runs after, outside.
    await this.database.transactional(async () => {
      if (Object.keys(patch).length) {
        await this.accounts.updateById(account.id, patch);
      }
      if (dropped.length) {
        await this.dropDefaults(account.id, dropped);
      }
      if (added.length) {
        await this.links.updateMany(
          {
            accountId: { eq: account.id },
            projectId: { ne: account.projectId },
            capabilities: { isNull: true },
          },
          { capabilities: account.capabilities },
        );
      }
    });
    if ((added.length || patch.config) && !account.revokedAt) {
      await this.reverify(await this.accounts.getById(account.id));
    }
    const updated = await this.accounts.getById(account.id);
    await this.audit("update", updated, projectId, user);
    return this.resourceOf(updated, projectId);
  }

  /**
   * Replaces an account's secret (the web and the CLI only), verifying the
   * new one when the provider can. A revoked account stays revoked.
   */
  public async rotate(
    projectId: number,
    ref: string,
    secret: string,
    user: UserAccountToken,
  ): Promise<AccountResource> {
    const account = await this.ownOf(projectId, ref);
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is revoked`);
    }
    const provider = this.providers.require(account.provider);
    if (provider.secret === "none") {
      throw new BadRequestError(
        `A ${provider.label} account holds no secret to rotate`,
      );
    }
    const clean = this.checkSecret(provider, secret)!;
    const verified = await this.runVerify(provider, {
      secret: clean,
      config: account.config,
      capabilities: account.capabilities,
    });
    await this.accounts.updateById(account.id, {
      secret: await this.seal.seal(
        clean,
        CredentialSealService.ACCOUNTS_PURPOSE,
      ),
      secretKeyVersion: CredentialSealService.KEY_VERSION,
      hint: clean.slice(-4),
      status: verified?.status ?? "active",
      statusMessage: (verified?.message ?? null) as never,
      expiresAt: (verified?.expiresAt ?? null) as never,
      // The quota was the old secret's: a new token starts unknown.
      quota: null as never,
      ...(verified
        ? {
            config: { ...account.config, ...verified.config },
            lastVerifiedAt: this.dateTime.nowISOString(),
          }
        : {}),
    });
    await this.readQuota(await this.accounts.getById(account.id));
    const updated = await this.accounts.getById(account.id);
    await this.audit("rotate", updated, projectId, user);
    return this.resourceOf(updated, projectId);
  }

  /**
   * Proves an account's credential again, from any project holding it,
   * and stores what the provider said. A provider that cannot verify leaves
   * it as it is, stamped.
   */
  public async verify(
    projectId: number,
    ref: string,
  ): Promise<AccountResource> {
    const { account } = await this.find(projectId, ref);
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is revoked`);
    }
    const status = await this.reverify(account);
    // A member verifying an account out of credit says it is topped up
    // (#Q5162): a key's check cannot see its credit, so their word ends
    // it, and what waited for the account starts. The sweep's check does
    // not: only this, by hand.
    if (status === "active" && account.exhaustion) {
      await this.credit.recover(account.id, "verified");
    }
    return this.resourceOf(await this.accounts.getById(account.id), projectId);
  }

  /**
   * Verifies one account and stores the result: the sweep's and
   * {@link verify}'s. An `inconclusive` answer keeps an account that was
   * `active` usable, with the reason.
   */
  public async reverify(account: Account): Promise<AccountStatus> {
    const provider = this.providers.require(account.provider);
    await this.readQuota(account);
    const verified = await this.runVerify(provider, {
      secret: await this.secretOf(account),
      config: account.config,
      capabilities: account.capabilities,
    });
    const now = this.dateTime.nowISOString();
    if (!verified) {
      await this.accounts.updateById(account.id, { lastVerifiedAt: now });
      return account.status;
    }
    // An account that worked and now does not rings its home's bell
    // (#Q5082), once: the next check finding it invalid again is silent.
    const broke =
      verified.status === "invalid" && this.statusOf(account) !== "invalid";
    await this.accounts.updateById(account.id, {
      status: verified.status,
      statusMessage: (verified.message ?? null) as never,
      ...(verified.expiresAt ? { expiresAt: verified.expiresAt } : {}),
      ...(verified.config
        ? { config: { ...account.config, ...verified.config } }
        : {}),
      lastVerifiedAt: now,
    });
    if (broke) {
      await this.emit(
        "account.invalid",
        account.projectId,
        account,
        undefined,
        {
          reason: verified.message,
        },
      );
    }
    return verified.status;
  }

  /**
   * Revokes an account: kept as a record, its secret wiped, never usable
   * again, no project's default any more.
   */
  public async revoke(
    projectId: number,
    ref: string,
    user: UserAccountToken,
  ): Promise<AccountResource> {
    const account = await this.ownOf(projectId, ref);
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is already revoked`);
    }
    // Revoking wipes the secret, and a tunnel and its DNS can only be taken
    // down with it (#Q5081): its uses of `ingress` hold the revoke.
    await this.assertUnused(
      account,
      (refs) => refs.filter((it) => it.capability === "ingress"),
      "it is revoked",
    );
    await this.database.transactional(async () => {
      const revoked = await this.accounts.updateMany(
        { id: { eq: account.id }, revokedAt: { isNull: true } },
        {
          revokedAt: this.dateTime.nowISOString(),
          status: "revoked",
          secret: null as never,
        },
      );
      if (revoked.length === 0) {
        throw new ConflictError(`"${account.name}" is already revoked`);
      }
      await this.links.updateMany(
        { accountId: { eq: account.id } },
        { defaultFor: [] },
      );
      // The row read before the wipe: a cleanup after the commit may still
      // need its token (#Q6439).
      await this.usage.revoked(account);
    });
    const updated = await this.accounts.getById(account.id);
    await this.audit("revoke", updated, projectId, user);
    await this.emit("account.revoked", projectId, updated, user.id);
    return this.resourceOf(updated, projectId);
  }

  /**
   * Deletes an account and its rows in `account_projects`, refused while
   * anything uses it.
   */
  public async delete(
    projectId: number,
    ref: string,
    user: UserAccountToken,
  ): Promise<void> {
    const account = await this.ownOf(projectId, ref);
    await this.assertUnused(account, (refs) => refs, "it is deleted");
    await this.database.transactional(async () => {
      await this.links.deleteMany({ accountId: { eq: account.id } });
      await this.accounts.deleteById(account.id);
    });
    await this.audit("delete", account, projectId, user);
    await this.emit("account.deleted", projectId, account, user.id);
  }

  /**
   * Lends an account of this, its home, project to another, with all of
   * its capabilities or some of them. Takes `account:lend` here (the
   * caller's gate) and in the borrower. Lending again to a project that
   * holds a loan changes what it was lent.
   */
  public async lend(
    projectId: number,
    ref: string,
    borrowerId: number,
    user: UserAccountToken,
    capabilities?: string[],
  ): Promise<AccountResource> {
    const account = await this.ownOf(projectId, ref);
    if (borrowerId === projectId) {
      throw new BadRequestError("A project holds its own accounts already");
    }
    if (account.revokedAt) {
      throw new ConflictError(`"${account.name}" is revoked`);
    }
    if (!(await this.projects.findById(borrowerId))) {
      throw new BadRequestError("No such project");
    }
    // ⚠️ ranks: imperative. A loan hands the credential to the borrower:
    // its rank is asked too, of a project the path does not name.
    await this.projectSecurity.assertRankIn(
      borrowerId,
      "account:lend",
      user,
      "the borrower",
    );
    const lent =
      capabilities === undefined
        ? undefined
        : this.providers.capabilitiesOf(
            this.providers.require(account.provider),
            capabilities,
          );
    const existing = await this.links.findOne({
      where: { accountId: { eq: account.id }, projectId: { eq: borrowerId } },
    });
    if (existing) {
      const before = existing.capabilities ?? account.capabilities;
      const after = lent ?? account.capabilities;
      const dropped = before.filter((it) => !after.includes(it));
      if (dropped.length) {
        await this.assertUnused(
          account,
          (refs) =>
            refs.filter(
              (it) =>
                it.projectId === borrowerId && dropped.includes(it.capability),
            ),
          `its loan stops serving ${dropped.join(", ")}`,
        );
      }
      await this.links.updateById(existing.id, {
        capabilities: (lent ?? null) as never,
        defaultFor: existing.defaultFor.filter((it) => after.includes(it)),
      });
    } else {
      await this.links.create({
        accountId: account.id,
        projectId: borrowerId,
        createdBy: user.id,
        ...(lent ? { capabilities: lent } : {}),
        defaultFor: [],
      });
    }
    await this.audit("lend", account, projectId, user, {
      borrowerId,
      ...(lent ? { capabilities: lent } : {}),
    });
    return this.resourceOf(account, projectId);
  }

  /**
   * Ends a loan, from either side: `account:lend` in the home or in the
   * borrower. Refused while something in the borrower uses the account.
   * Its defaults there go with the row.
   */
  public async unlend(
    projectId: number,
    ref: string,
    borrowerId: number,
    user: UserAccountToken,
  ): Promise<void> {
    const { account } = await this.find(projectId, ref);
    if (borrowerId === account.projectId) {
      throw new BadRequestError(
        "A home holds its own account: move or delete it instead",
      );
    }
    const loan = await this.links.findOne({
      where: { accountId: { eq: account.id }, projectId: { eq: borrowerId } },
    });
    if (!loan) {
      throw new NotFoundError("Account not lent to this project");
    }
    // ⚠️ ranks: imperative, an OR a middleware cannot express.
    const mayBorrower = await this.ranks.can(
      await this.projectSecurity.organizationIdOf(borrowerId),
      "account:lend",
      user,
    );
    const mayHome =
      !mayBorrower &&
      (await this.ranks.can(
        await this.projectSecurity.organizationIdOf(account.projectId),
        "account:lend",
        user,
      ));
    if (!mayBorrower && !mayHome) {
      throw new ForbiddenError(
        "Ending a loan needs account:lend in the borrowing project or in the account's home",
      );
    }
    await this.assertUnused(
      account,
      (refs) => refs.filter((it) => it.projectId === borrowerId),
      "its loan ends",
    );
    await this.database.transactional(async () => {
      await this.links.deleteById(loan.id);
      await this.usage.unlent(account.id, borrowerId);
    });
    await this.audit("unlend", account, account.projectId, user, {
      borrowerId,
    });
  }

  /**
   * Gives an account of this, its home, project another home: same id,
   * secret and loans. Takes `account:manage` here (the caller's gate) and
   * in the target. A name the target holds is refused, never renamed. A
   * loan to the target becomes its home row; the home it leaves keeps no
   * row, so it loses the account and the defaults it was, which the answer
   * names. Refused while something in the home it leaves uses it.
   */
  public async move(
    projectId: number,
    ref: string,
    targetId: number,
    user: UserAccountToken,
  ): Promise<AccountMoveResult> {
    const account = await this.ownOf(projectId, ref);
    if (targetId === projectId) {
      throw new BadRequestError("The account is already in this project");
    }
    const target = await this.projects.findById(targetId);
    if (!target) {
      throw new BadRequestError("No such project");
    }
    // ⚠️ ranks: imperative. The target is a project the path does not name.
    await this.projectSecurity.assertRankIn(
      targetId,
      "account:manage",
      user,
      "the target",
    );
    const clash = await this.accounts.findOne({
      where: { projectId: { eq: targetId }, name: { eq: account.name } },
    });
    if (clash) {
      throw new ConflictError(
        `${target.title} already has an account named "${account.name}": rename one of them first`,
      );
    }
    await this.assertUnused(
      account,
      (refs) => refs.filter((it) => it.projectId === projectId),
      "it leaves this project",
    );
    const from = await this.projects.getById(projectId);
    const home = await this.links.findOne({
      where: { accountId: { eq: account.id }, projectId: { eq: projectId } },
    });
    // The account's home and its rows in `account_projects` move together:
    // half a move leaves an account no project holds as its home.
    await this.database.transactional(async () => {
      const moved = await this.accounts.updateMany(
        { id: { eq: account.id }, projectId: { eq: projectId } },
        { projectId: targetId },
      );
      if (moved.length === 0) {
        throw new ConflictError(
          "The account changed project meanwhile; read it again",
        );
      }
      if (home) await this.links.deleteById(home.id);
      const loan = await this.links.findOne({
        where: { accountId: { eq: account.id }, projectId: { eq: targetId } },
      });
      if (loan) {
        await this.links.updateById(loan.id, { capabilities: null as never });
      } else {
        await this.links.create({
          accountId: account.id,
          projectId: targetId,
          createdBy: user.id,
          defaultFor: [],
        });
      }
      await this.usage.unlent(account.id, projectId);
    });
    const updated = await this.accounts.getById(account.id);
    await this.audit("move", updated, targetId, user, { fromId: projectId });
    return {
      account: await this.resourceOf(updated, targetId),
      from: {
        id: from.id,
        title: from.title,
        ...(from.slug ? { slug: from.slug } : {}),
      },
      wasDefaultFor: home?.defaultFor ?? [],
    };
  }

  /**
   * Makes an account, own or lent, the project's default for one
   * capability: the one a use that names no account takes. The project's
   * other accounts stop being the default for it.
   */
  public async setDefault(
    projectId: number,
    ref: string,
    capability: string,
  ): Promise<AccountResource> {
    if (ACCOUNT_NO_DEFAULT_CAPABILITIES.includes(capability)) {
      throw new BadRequestError(
        `Nothing takes a default account for ${capability}: a copy deploys through the account its Settings tab names`,
      );
    }
    const { account, link } = await this.find(projectId, ref);
    if (this.statusOf(account) === "revoked") {
      throw new ConflictError(`"${account.name}" is revoked`);
    }
    if (!this.capabilitiesIn(account, link).includes(capability)) {
      throw new BadRequestError(
        `"${account.name}" does not serve ${capability} in this project`,
      );
    }
    // Cleared and set together: a failure between the two would leave the
    // project with no default for the capability.
    await this.database.transactional(async () => {
      await this.clearDefault(projectId, capability);
      await this.links.updateById(link.id, {
        defaultFor: [
          ...link.defaultFor.filter((it) => it !== capability),
          capability,
        ],
      });
    });
    return this.resourceOf(account, projectId);
  }

  /**
   * Leaves a project with no default set by hand for a capability.
   */
  public async clearDefault(
    projectId: number,
    capability: string,
  ): Promise<void> {
    const rows = await this.links.findMany({
      where: { projectId: { eq: projectId } },
    });
    for (const row of rows) {
      if (row.defaultFor.includes(capability)) {
        await this.links.updateById(row.id, {
          defaultFor: row.defaultFor.filter((it) => it !== capability),
        });
      }
    }
  }

  /**
   * Stamps an account's last use: a deploy, a job or a tunnel call spent it.
   */
  public async touch(accountId: string): Promise<void> {
    await this.accounts.updateById(accountId, {
      lastUsedAt: this.dateTime.nowISOString(),
    });
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  /**
   * The accounts a project holds: its own, then the ones lent to it, newest
   * first in each, optionally of one provider or serving one capability
   * here.
   */
  public async list(
    projectId: number,
    filter: { provider?: string; capability?: string } = {},
  ): Promise<AccountResource[]> {
    const pairs = await this.pairsOf(projectId);
    const kept = pairs.filter(
      ({ account, link }) =>
        (!filter.provider || account.provider === filter.provider) &&
        (!filter.capability ||
          this.capabilitiesIn(account, link).includes(filter.capability)),
    );
    const own = kept
      .filter(({ account }) => account.projectId === projectId)
      .sort((a, b) => this.newest(a.account.createdAt, b.account.createdAt));
    const lent = kept
      .filter(({ account }) => account.projectId !== projectId)
      .sort((a, b) => this.newest(a.link.createdAt, b.link.createdAt));
    return this.toResources(
      [...own, ...lent].map((it) => it.account),
      projectId,
      { pairs },
    );
  }

  /**
   * One account this project holds, own or lent, by id or by name (its own
   * first), with its row here; 404 otherwise.
   */
  public async find(
    projectId: number,
    ref: string,
  ): Promise<{ account: Account; link: AccountProject }> {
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
          ? "Account not found"
          : `No account "${ref}" in this project: it was renamed, deleted or is no longer lent here`,
      );
    }
    return found;
  }

  /**
   * One account by id, whatever its project: a consumer's, once
   * {@link refusalFor} said it may use it.
   */
  public async get(id: string): Promise<Account> {
    return this.accounts.getById(id);
  }

  /**
   * The capabilities an account serves in a project through its row there:
   * the account's own, narrowed by a loan.
   */
  public capabilitiesIn(account: Account, link: AccountProject): string[] {
    return link.capabilities
      ? account.capabilities.filter((it) => link.capabilities!.includes(it))
      : [...account.capabilities];
  }

  /**
   * What an account reads as now: `revoked` once revoked, `invalid` once
   * past its expiry, else what the last verification found.
   */
  public statusOf(account: Account): AccountStatus {
    if (account.revokedAt) return "revoked";
    if (
      account.expiresAt &&
      Date.parse(account.expiresAt) <= this.dateTime.nowMillis()
    ) {
      return "invalid";
    }
    return account.status;
  }

  /**
   * Whether an account is usable and serves `capability` in the project of
   * `link`.
   */
  public usableIn(
    account: Account,
    link: AccountProject,
    capability: string,
  ): boolean {
    return (
      this.isUsable(account) &&
      this.capabilitiesIn(account, link).includes(capability)
    );
  }

  /**
   * The accounts a project may use for a capability right now: held here,
   * serving it here, neither revoked nor expired, oldest arrival first.
   */
  public async usable(
    projectId: number,
    capability: string,
  ): Promise<Array<{ account: Account; link: AccountProject }>> {
    return this.usableFromPairs(await this.pairsOf(projectId), capability);
  }

  /**
   * The project's default account for a capability: the one set by hand
   * while it is usable, else (with `fallback`, the default) the oldest
   * usable one, so a project holding one always has a default. Undefined
   * with none.
   */
  public async defaultFor(
    projectId: number,
    capability: string,
    options: { fallback?: boolean } = {},
  ): Promise<Account | undefined> {
    return this.defaultFromPairs(
      await this.pairsOf(projectId),
      capability,
      options,
    );
  }

  protected usableFromPairs(
    pairs: ReadonlyArray<{ account: Account; link: AccountProject }>,
    capability: string,
  ): Array<{ account: Account; link: AccountProject }> {
    return pairs
      .filter(({ account, link }) => this.usableIn(account, link, capability))
      .sort(
        (a, b) =>
          Date.parse(String(a.link.createdAt)) -
          Date.parse(String(b.link.createdAt)),
      );
  }

  protected defaultFromPairs(
    pairs: ReadonlyArray<{ account: Account; link: AccountProject }>,
    capability: string,
    options: { fallback?: boolean } = {},
  ): Account | undefined {
    const usable = this.usableFromPairs(pairs, capability);
    const chosen = usable.find((it) => it.link.defaultFor.includes(capability));
    if (chosen) return chosen.account;
    return options.fallback === false ? undefined : usable[0]?.account;
  }

  /**
   * Why a project cannot use an account for a capability now, or undefined
   * when it can: deleted, revoked, expired, not held here, or not serving
   * that capability here. The caller fails with this reason rather than
   * switching to another account.
   */
  public async refusalFor(
    projectId: number,
    ref: { id: string; name?: string },
    capability: string,
  ): Promise<string | undefined> {
    return (await this.checkFor(projectId, ref, capability)).refusal;
  }

  /**
   * {@link refusalFor} with the row it read, for a caller that checks more of
   * the account: absent only when the refusal says it was deleted.
   */
  public async checkFor(
    projectId: number,
    ref: { id: string; name?: string },
    capability: string,
  ): Promise<{ refusal?: string; account?: Account }> {
    const account = await this.accounts.findById(ref.id);
    return {
      refusal: await this.refusalOfRow(projectId, ref, capability, account),
      account,
    };
  }

  protected async refusalOfRow(
    projectId: number,
    ref: { id: string; name?: string },
    capability: string,
    account: Account | undefined,
  ): Promise<string | undefined> {
    const name = account?.name ?? ref.name ?? ref.id;
    if (!account) {
      return `The account "${name}" was deleted: pick another one, or add one in Settings > Accounts`;
    }
    const status = this.statusOf(account);
    if (status === "revoked") {
      return `The account "${name}" is revoked: pick another one, or add one in Settings > Accounts`;
    }
    if (account.expiresAt && status === "invalid") {
      return `The account "${name}" expired: rotate its secret in Settings > Accounts`;
    }
    const link = await this.links.findOne({
      where: { accountId: { eq: account.id }, projectId: { eq: projectId } },
    });
    if (!link) {
      return `The account "${name}" is no longer lent to this project`;
    }
    if (!this.capabilitiesIn(account, link).includes(capability)) {
      return `The account "${name}" does not serve ${capability} in this project`;
    }
    return undefined;
  }

  /**
   * Asks the account's provider how much of its allowance is spent, when
   * the provider can say (a Copilot account's month, #Q5297), and lays the
   * answer over the account's windows. Best effort: a provider that cannot
   * be reached never fails the action that asked. `cancellable` is for the
   * sweep: see `BestEffort.run`.
   */
  public async readQuota(
    account: Account,
    options: { cancellable?: boolean } = {},
  ): Promise<void> {
    const provider = this.providers.get(account.provider);
    if (!provider?.quota || account.revokedAt) return;
    await this.bestEffort.run(
      "account quota read failed",
      async () => {
        const windows = await provider.quota!({
          secret: await this.secretOf(account),
          config: account.config,
          capabilities: account.capabilities,
        });
        if (windows?.length) await this.quotas.record(account.id, windows);
      },
      options,
    );
  }

  /**
   * The quarter-hour sweep (#Q5297): reads the quota of every account whose
   * provider can tell it, revoked ones left out.
   */
  public async readQuotas(): Promise<number> {
    const readable = new Set(
      this.providers
        .list()
        .filter((it) => it.quota)
        .map((it) => it.id),
    );
    if (readable.size === 0) return 0;
    const rows = await this.accounts.findMany({
      where: {
        provider: { inArray: [...readable] },
        revokedAt: { isNull: true },
      },
    });
    for (const account of rows) {
      await this.readQuota(account, { cancellable: true });
    }
    return rows.length;
  }

  /**
   * An account's secret, opened from its seal, or undefined for one that
   * holds none. Only the code spending it calls this; nothing may answer it.
   */
  public async secretOf(account: Account): Promise<string | undefined> {
    if (!account.secret) return undefined;
    return this.seal.open(
      account.secret,
      CredentialSealService.ACCOUNTS_PURPOSE,
    );
  }

  /**
   * Every account of every project, for the admin list and the sweep.
   */
  public async all(where: { provider?: string } = {}): Promise<Account[]> {
    return this.accounts.findMany({
      where: where.provider ? { provider: { eq: where.provider } } : {},
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
  }

  /**
   * What a member of `projectId` reads of each account: field by field,
   * never the secret.
   */
  public async toResources(
    rows: Account[],
    projectId: number,
    options: {
      pairs?: ReadonlyArray<{ account: Account; link: AccountProject }>;
    } = {},
  ): Promise<AccountResource[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const links = await this.links.findMany({
      where: { accountId: { inArray: ids } },
    });
    const projectIds = [
      ...new Set([
        ...rows.map((row) => row.projectId),
        ...links.map((link) => link.projectId),
      ]),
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
    const ref = (id: number) => {
      const project = known.find((row) => row.id === id);
      return {
        id,
        title: project?.title ?? "",
        ...(project?.slug ? { slug: project.slug } : {}),
      };
    };
    // The defaults as a use resolves them, fallback included, computed in
    // memory from a single pairsOf read instead of once per capability (#Q5365).
    const capabilities = [
      ...new Set(rows.flatMap((row) => row.capabilities)),
    ].filter((it) => !ACCOUNT_NO_DEFAULT_CAPABILITIES.includes(it));
    const defaults = new Map<string, string | undefined>();
    if (capabilities.length > 0) {
      const pairs = options.pairs ?? (await this.pairsOf(projectId));
      for (const capability of capabilities) {
        defaults.set(capability, this.defaultFromPairs(pairs, capability)?.id);
      }
    }
    return rows.map((row) => {
      const here = links.find(
        (link) => link.accountId === row.id && link.projectId === projectId,
      );
      const served = here ? this.capabilitiesIn(row, here) : [];
      const creator = creators.find((user) => user.id === row.createdBy);
      const name = creator?.firstName ?? creator?.username ?? undefined;
      const isHome = row.projectId === projectId;
      return {
        id: row.id,
        name: row.name,
        provider: row.provider,
        capabilities: served,
        accountCapabilities: [...row.capabilities],
        config: { ...row.config },
        ...(row.hint ? { hint: row.hint } : {}),
        status: this.statusOf(row),
        ...(row.statusMessage ? { statusMessage: row.statusMessage } : {}),
        ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
        ...(row.lastVerifiedAt ? { lastVerifiedAt: row.lastVerifiedAt } : {}),
        ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
        ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}),
        ...(row.quota?.length
          ? { quota: row.quota.map((it) => ({ ...it })) }
          : {}),
        ...(row.exhaustion && !row.revokedAt
          ? { exhaustion: { ...row.exhaustion } }
          : {}),
        createdAt: String(row.createdAt),
        ...(row.createdBy
          ? { createdBy: { id: row.createdBy, ...(name ? { name } : {}) } }
          : {}),
        home: ref(row.projectId),
        isHome,
        defaultFor: served.filter((it) => defaults.get(it) === row.id),
        defaultSetFor: served.filter(
          (it) =>
            here?.defaultFor.includes(it) &&
            !ACCOUNT_NO_DEFAULT_CAPABILITIES.includes(it),
        ),
        ...(isHome
          ? {
              lentTo: links
                .filter(
                  (link) =>
                    link.accountId === row.id &&
                    link.projectId !== row.projectId,
                )
                .map((link) => ({
                  ...ref(link.projectId),
                  ...(link.capabilities
                    ? { capabilities: [...link.capabilities] }
                    : {}),
                })),
            }
          : {}),
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /**
   * An account of this, its home, project, by id or name.
   */
  protected async ownOf(projectId: number, ref: string): Promise<Account> {
    const { account } = await this.find(projectId, ref);
    if (account.projectId !== projectId) {
      throw new ForbiddenError(
        `"${account.name}" is lent to this project: its home project manages it`,
      );
    }
    return account;
  }

  /**
   * Every account a project holds, with its row here.
   */
  protected async pairsOf(
    projectId: number,
  ): Promise<Array<{ account: Account; link: AccountProject }>> {
    const links = await this.links.findMany({
      where: { projectId: { eq: projectId } },
    });
    if (links.length === 0) return [];
    const rows = await this.accounts.findMany({
      where: { id: { inArray: links.map((link) => link.accountId) } },
    });
    return links.flatMap((link) => {
      const account = rows.find((row) => row.id === link.accountId);
      return account ? [{ account, link }] : [];
    });
  }

  protected isUsable(account: Account): boolean {
    const status = this.statusOf(account);
    return status !== "revoked" && !(account.expiresAt && status === "invalid");
  }

  protected newest(a: unknown, b: unknown): number {
    return Date.parse(String(b)) - Date.parse(String(a));
  }

  protected async resourceOf(
    account: Account,
    projectId: number,
  ): Promise<AccountResource> {
    const [resource] = await this.toResources([account], projectId);
    return resource!;
  }

  protected async assertNameFree(projectId: number, name: string) {
    const taken = await this.accounts.findOne({
      where: { projectId: { eq: projectId }, name: { eq: name } },
    });
    if (taken) {
      throw new ConflictError(`An account is already named "${name}"`);
    }
  }

  /**
   * Refuses a change while something uses the account in a way it would
   * break, naming up to five of them.
   */
  protected async assertUnused(
    account: Account,
    pick: (refs: AccountReference[]) => AccountReference[],
    when: string,
  ): Promise<void> {
    const named = pick(await this.usage.references(account.id));
    if (named.length === 0) return;
    const names = named.map((it) => it.name);
    const rest = names.length - 5;
    throw new ConflictError(
      `"${account.name}" is used by ${names.slice(0, 5).join(", ")}${rest > 0 ? ` and ${rest} more` : ""}: repoint them before ${when}`,
    );
  }

  /**
   * Removes capabilities from every default of an account, the ones it no
   * longer serves.
   */
  protected async dropDefaults(
    accountId: string,
    capabilities: string[],
  ): Promise<void> {
    const rows = await this.links.findMany({
      where: { accountId: { eq: accountId } },
    });
    for (const row of rows) {
      const kept = row.defaultFor.filter((it) => !capabilities.includes(it));
      if (kept.length !== row.defaultFor.length) {
        await this.links.updateById(row.id, { defaultFor: kept });
      }
    }
  }

  protected configOf(
    provider: AccountProvider,
    config: Record<string, unknown>,
    capabilities: string[],
  ): Record<string, unknown> {
    return provider.config ? provider.config(config, capabilities) : config;
  }

  /**
   * The secret a write brings, checked against what the provider holds,
   * trimmed; undefined when it holds none.
   */
  protected checkSecret(
    provider: AccountProvider,
    secret: string | undefined,
  ): string | undefined {
    const clean = secret?.trim() || undefined;
    if (provider.secret === "none") {
      if (clean) {
        throw new BadRequestError(
          `A ${provider.label} account holds no secret`,
        );
      }
      return undefined;
    }
    if (!clean) {
      if (provider.secret === "required") {
        throw new BadRequestError(
          `A ${provider.label} account needs its token or key`,
        );
      }
      return undefined;
    }
    if (provider.validateSecret) {
      provider.validateSecret(clean);
    } else if (!/^[\x21-\x7e]{16,4096}$/.test(clean) || /["\\]/.test(clean)) {
      throw new BadRequestError(
        "A token or key is 16 to 4096 printable characters, with no space, quote or backslash",
      );
    }
    return clean;
  }

  protected async runVerify(
    provider: AccountProvider,
    input: {
      secret?: string;
      config: Record<string, unknown>;
      capabilities: string[];
    },
  ) {
    if (!provider.verify) return undefined;
    return provider.verify(input);
  }

  /**
   * Records an account's project event (#Q5082), best effort: the account
   * changed already. A deleted account's event names no resource.
   */
  protected async emit(
    name:
      | "account.created"
      | "account.revoked"
      | "account.deleted"
      | "account.invalid",
    projectId: number,
    account: Account,
    actorId: string | undefined,
    extra: { reason?: string } = {},
  ): Promise<void> {
    await this.bestEffort.run(name, async () => {
      const project = await this.projects.getById(projectId);
      await this.projectEvents.emit({
        projectId,
        name,
        subjectId: account.name,
        ...(actorId ? { actorId } : {}),
        fields: {
          project: project.title,
          title: account.name,
          account: account.name,
          provider: account.provider,
          ...(extra.reason ? { reason: extra.reason.slice(0, 500) } : {}),
          ...(actorId ? { actor_id: actorId } : {}),
          url: `/${project.slug || `project-${project.id}`}/settings/accounts`,
        },
      });
    });
  }

  /**
   * One audit row: who did what to which account, in the project it
   * happened in. Never the secret, nor its hint.
   */
  protected async audit(
    action:
      | "create"
      | "update"
      | "rotate"
      | "revoke"
      | "delete"
      | "lend"
      | "unlend"
      | "move",
    account: Account,
    projectId: number,
    user: UserAccountToken,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.audits.account.logSuccess(action, {
      ...this.audits.actor(user),
      ...this.audits.scope(projectId),
      resourceType: "account",
      resourceId: account.id,
      description: account.name,
      metadata: { provider: account.provider, ...metadata },
    });
  }
}
