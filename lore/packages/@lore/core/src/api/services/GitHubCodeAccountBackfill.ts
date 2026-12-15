import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { accountProjects } from "../entities/accountProjects.ts";
import { type Account, accounts } from "../entities/accounts.ts";
import {
  type ProjectRepository,
  projectRepositories,
} from "../entities/projectRepositories.ts";
import { CODE_CAPABILITY } from "../schemas/codeProviderSchema.ts";
import { GitHubCodeAccounts } from "./GitHubCodeAccounts.ts";

/**
 * Gives every GitHub connection made before code accounts its account
 * (#Q4970, epic #E208): one `github` account per App installation, homed in
 * the project that connected through it first, lent to every other project
 * connected through it, and named on each row (`codeAccountId`).
 *
 * - **Deterministic**: the home is the project of the oldest connection
 *   (`connectedAt`), the lowest project id on a tie; the account is named
 *   `github-<owner>` after that connection's repository owner.
 * - **Idempotent**: an installation that has a GitHub account already
 *   (any project, not revoked) gets no second one; a loan that exists is
 *   kept; a row naming an account is left alone. A second run writes
 *   nothing.
 * - **Connected rows only**: a disconnected row keeps no account, so an
 *   uninstalled installation brings none back.
 *
 * Runs once per process on the first connect read that needs it
 * ({@link ensure}) and nightly (`accounts.backfill-github`).
 */
export class GitHubCodeAccountBackfill {
  protected readonly log = $logger();
  protected readonly rows = $repository(projectRepositories);
  protected readonly accounts = $repository(accounts);
  protected readonly links = $repository(accountProjects);
  protected done?: Promise<void>;

  /**
   * The backfill, once per process; a failed run is forgotten, so the next
   * call tries again.
   */
  public async ensure(): Promise<void> {
    this.done ??= this.run().then(
      () => undefined,
      (error: unknown) => {
        this.done = undefined;
        throw error;
      },
    );
    return this.done;
  }

  /**
   * Writes what is missing, and answers how much.
   */
  public async run(): Promise<{
    accounts: number;
    loans: number;
    rows: number;
  }> {
    const pending = (
      await this.rows.findMany({
        where: {
          codeProvider: { eq: "github" },
          codeAccountId: { isNull: true },
          disconnectedAt: { isNull: true },
        },
      })
    ).filter((row) => row.installationId !== undefined);
    const result = { accounts: 0, loans: 0, rows: 0 };
    if (pending.length === 0) return result;

    const byInstallation = new Map<number, ProjectRepository[]>();
    for (const row of pending) {
      const id = row.installationId as number;
      byInstallation.set(id, [...(byInstallation.get(id) ?? []), row]);
    }
    const existing: Account[] = (
      await this.accounts.findMany({
        where: {
          provider: { eq: GitHubCodeAccounts.PROVIDER },
          revokedAt: { isNull: true },
        },
      })
    ).sort(
      (a, b) =>
        Date.parse(String(a.createdAt)) - Date.parse(String(b.createdAt)),
    );

    for (const [installationId, group] of [...byInstallation].sort(
      ([a], [b]) => a - b,
    )) {
      const ordered = [...group].sort(
        (a, b) =>
          Date.parse(String(a.connectedAt)) -
            Date.parse(String(b.connectedAt)) || a.projectId - b.projectId,
      );
      let account: Account | undefined = existing.find(
        (it) => Number(it.config.installationId) === installationId,
      );
      if (!account) {
        const { account: settled, created } = await this.settle(
          installationId,
          ordered[0],
        );
        existing.push(settled);
        account = settled;
        if (created) result.accounts += 1;
      }
      const linked = new Set(
        (
          await this.links.findMany({
            where: { accountId: { eq: account.id } },
            columns: ["projectId"],
          })
        ).map((it) => it.projectId),
      );
      for (const row of ordered) {
        if (!linked.has(row.projectId)) {
          try {
            await this.links.create({
              accountId: account.id,
              projectId: row.projectId,
              ...(row.connectedBy ? { createdBy: row.connectedBy } : {}),
              defaultFor: [],
            });
            result.loans += 1;
          } catch (error) {
            // Another run (an isolate's first connect) wrote it first.
            const [held] = await this.links.findMany({
              where: {
                accountId: { eq: account.id },
                projectId: { eq: row.projectId },
              },
              limit: 1,
            });
            if (!held) throw error;
          }
          linked.add(row.projectId);
        }
        await this.rows.updateById(row.id, { codeAccountId: account.id });
        result.rows += 1;
      }
    }
    this.log.info("github code accounts backfilled", result);
    return result;
  }

  /**
   * The installation's one account, whatever runs at the same time: every
   * run creates, then keeps the oldest account of the installation (ties by
   * id) and deletes its own when it lost, so concurrent first connects in
   * two isolates end on the same account.
   */
  protected async settle(
    installationId: number,
    home: ProjectRepository,
  ): Promise<{ account: Account; created: boolean }> {
    let mine: Account | undefined;
    let failure: unknown;
    try {
      mine = await this.create(installationId, home);
    } catch (error) {
      failure = error;
    }
    const [winner] = (
      await this.accounts.findMany({
        where: {
          provider: { eq: GitHubCodeAccounts.PROVIDER },
          revokedAt: { isNull: true },
        },
      })
    )
      .filter((it) => Number(it.config.installationId) === installationId)
      .sort(
        (a, b) =>
          Date.parse(String(a.createdAt)) - Date.parse(String(b.createdAt)) ||
          a.id.localeCompare(b.id),
      );
    if (!winner) throw failure;
    if (mine && mine.id !== winner.id) {
      await this.links.deleteMany({ accountId: { eq: mine.id } });
      await this.accounts.deleteById(mine.id);
    }
    return { account: winner, created: mine?.id === winner.id };
  }

  /**
   * The installation's account, homed in the project of its oldest
   * connection, with the home row every account has.
   */
  protected async create(
    installationId: number,
    home: ProjectRepository,
  ): Promise<Account> {
    const login = home.owner;
    const account = await this.accounts.create({
      projectId: home.projectId,
      ...(home.connectedBy ? { createdBy: home.connectedBy } : {}),
      name: await GitHubCodeAccounts.freeName(
        this.accounts,
        home.projectId,
        login,
      ),
      provider: GitHubCodeAccounts.PROVIDER,
      capabilities: [CODE_CAPABILITY],
      config: { installationId, accountLogin: login },
      status: "active",
    });
    await this.links.create({
      accountId: account.id,
      projectId: home.projectId,
      ...(home.connectedBy ? { createdBy: home.connectedBy } : {}),
      defaultFor: [],
    });
    return account;
  }
}
