import type { Account } from "../entities/accounts.ts";

/**
 * What uses an account from a module that is not core (#E206, folio
 * #F1596), the account-side twin of `HostUsageRegistry`. Accounts are
 * core's and their users are not (`@lore/ship`'s copies deploy with one,
 * later machines and repositories), and core cannot import them, so
 * `AccountService` asks here:
 *
 * - **references**: what uses an account, each with the project it is in
 *   and the capability it uses. A delete is refused over any; ending a loan
 *   over one in the borrower; narrowing a loan or the account's own
 *   capabilities over one whose capability would go.
 * - **hooks**: told once a project lost an account (`onUnlent`, its loan
 *   ended or it moved away) or the account was revoked (`onRevoked`), so a
 *   pin can let go of it instead of failing every run. A revoke wipes the
 *   account's secret, so its hook is handed the account as it was before.
 *
 * All answer empty with nothing registered.
 */
export class AccountUsageRegistry {
  protected readonly readers: AccountReferenceReader[] = [];
  protected readonly unlentHooks: AccountUnlentHook[] = [];
  protected readonly revokedHooks: AccountRevokedHook[] = [];

  public registerReferences(reader: AccountReferenceReader): void {
    this.readers.push(reader);
  }

  public onUnlent(hook: AccountUnlentHook): void {
    this.unlentHooks.push(hook);
  }

  public onRevoked(hook: AccountRevokedHook): void {
    this.revokedHooks.push(hook);
  }

  /**
   * Everything using this account, in registration order; in one project
   * when `projectId` is given.
   */
  public async references(
    accountId: string,
    projectId?: number,
  ): Promise<AccountReference[]> {
    const found = await Promise.all(
      this.readers.map((reader) => reader(accountId)),
    );
    return found
      .flat()
      .filter((ref) => projectId === undefined || ref.projectId === projectId);
  }

  public async unlent(accountId: string, projectId: number): Promise<void> {
    for (const hook of this.unlentHooks) await hook(accountId, projectId);
  }

  /**
   * `account` is the row as it was before the revoke, its secret still
   * sealed in it.
   */
  public async revoked(account: Account): Promise<void> {
    for (const hook of this.revokedHooks) await hook(account);
  }
}

/**
 * One thing using an account: its name as a sentence shows it
 * (`acme/production`), the project it lives in, and the capability it uses.
 */
export interface AccountReference {
  name: string;
  projectId: number;
  capability: string;
}

export type AccountReferenceReader = (
  accountId: string,
) => Promise<AccountReference[]>;

export type AccountUnlentHook = (
  accountId: string,
  projectId: number,
) => Promise<void>;

export type AccountRevokedHook = (account: Account) => Promise<void>;
