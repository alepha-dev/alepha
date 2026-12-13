import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { accountProjects } from "../entities/accountProjects.ts";
import { accounts } from "../entities/accounts.ts";
import { agentAccountProjects } from "../entities/agentAccountProjects.ts";
import {
  agentAccounts,
  type LegacyAgentAccount,
} from "../entities/agentAccounts.ts";
import { projects } from "../entities/projects.ts";
import { CredentialSealService } from "./CredentialSealService.ts";

/**
 * Copies the agent accounts of `agent_accounts` into `accounts` (#Q4960,
 * epic #E206), so every reader of an agent account reads one table.
 *
 * - **Verbatim**: an account keeps its id and its exact name, so what names
 *   it keeps resolving with no translation: `chat_agents.agentAccountId`,
 *   a job's `input.agentAccount.id`, `prompts.agentAccount` and
 *   `prompt_queue.agentAccount` (by name).
 * - **Re-sealed**: its secret is opened under the legacy label and sealed
 *   again under `CredentialSealService.ACCOUNTS_PURPOSE`.
 * - **Its projects**: a home row (the legacy table had none) and one row per
 *   loan, each dated as the account or the loan was, so the oldest usable
 *   account is still the one that stands in for a project with no default.
 *   `projects.defaultAgentAccountId` becomes `defaultFor: ["agent"]` on that
 *   project's row.
 * - **Once**: a legacy row is closed (`revokedAt`) once its account and
 *   loans are copied, or once it is found already copied. Nothing writes
 *   the legacy tables any more, so a row read again would bring back an
 *   account deleted since, a loan ended since, or a home moved since. A run
 *   cut short leaves its rows open, and the next one finishes them; a row
 *   whose name is taken in its home stays open, for its owner.
 * - **Active rows only**: a revoked account is not copied.
 * - **A secret it cannot open is skipped**: that row stays open, with a
 *   warning, and the run goes on (#Q5110).
 *
 * {@link ensure} runs it once per process before the first agent account
 * is read; the nightly `accounts.backfill-agents` job runs it again.
 *
 * ⚠️ `agent_accounts` and `agent_account_projects` were not dropped with the
 * other legacy tables (#Q4968): an instance that has never run this copy,
 * production among them until the cutover (#Q4956), still holds its
 * accounts only there, sealed, and no migration can re-seal them. Drop both
 * tables, this class and its job once production has run it.
 */
export class AgentAccountBackfill {
  /**
   * The seal label of a legacy agent account's secret.
   */
  public static readonly LEGACY_PURPOSE = "lore:agent-accounts:v1";

  protected readonly log = $logger();
  protected readonly legacy = $repository(agentAccounts);
  protected readonly legacyLoans = $repository(agentAccountProjects);
  protected readonly accounts = $repository(accounts);
  protected readonly links = $repository(accountProjects);
  protected readonly projects = $repository(projects);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected done?: Promise<void>;

  /**
   * The backfill, once per process: what every agent account read awaits.
   * A failed run is forgotten, so the next read tries again.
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
   * Copies what is missing, and answers what it wrote.
   */
  public async run(): Promise<{ accounts: number; links: number }> {
    const rows = await this.legacy.findMany({
      where: { revokedAt: { isNull: true } },
    });
    if (rows.length === 0) return { accounts: 0, links: 0 };
    const ids = rows.map((row) => row.id);
    const present = new Set(
      (
        await this.accounts.findMany({
          where: { id: { inArray: ids } },
          columns: ["id"],
        })
      ).map((row) => row.id),
    );
    const linked = new Set(
      (
        await this.links.findMany({
          where: { accountId: { inArray: ids } },
          columns: ["accountId", "projectId"],
        })
      ).map((row) => `${row.accountId}:${row.projectId}`),
    );
    const loans = await this.legacyLoans.findMany({
      where: { accountId: { inArray: ids } },
    });
    const projectIds = [
      ...new Set([
        ...rows.map((row) => row.projectId),
        ...loans.map((loan) => loan.projectId),
      ]),
    ];
    const defaults = new Map(
      (
        await this.projects.findMany({
          where: { id: { inArray: projectIds } },
          columns: ["id", "defaultAgentAccountId"],
        })
      ).map((row) => [row.id, row.defaultAgentAccountId ?? undefined]),
    );
    let copied = 0;
    let links = 0;
    for (const row of rows) {
      // Already copied by an earlier run that closed nothing: its rows in
      // `account_projects` are the truth now, whatever was ended since.
      if (present.has(row.id)) {
        await this.close(row.id);
        continue;
      }
      if (!(await this.copy(row))) continue;
      copied += 1;
      const rowsOf = [
        {
          projectId: row.projectId,
          createdAt: String(row.createdAt),
          createdBy: row.createdBy,
        },
        ...loans
          .filter((loan) => loan.accountId === row.id)
          .map((loan) => ({
            projectId: loan.projectId,
            createdAt: String(loan.createdAt),
            createdBy: loan.createdBy,
          })),
      ];
      for (const link of rowsOf) {
        if (linked.has(`${row.id}:${link.projectId}`)) continue;
        await this.links.create({
          accountId: row.id,
          projectId: link.projectId,
          createdAt: link.createdAt as never,
          ...(link.createdBy ? { createdBy: link.createdBy } : {}),
          defaultFor: defaults.get(link.projectId) === row.id ? ["agent"] : [],
        });
        linked.add(`${row.id}:${link.projectId}`);
        links += 1;
      }
      await this.close(row.id);
    }
    if (copied || links) {
      this.log.info("agent accounts copied into accounts", {
        accounts: copied,
        links,
      });
    }
    return { accounts: copied, links };
  }

  /**
   * Closes a legacy row, so no later run reads it again.
   */
  protected async close(id: string): Promise<void> {
    await this.legacy.updateById(id, {
      revokedAt: this.dateTime.nowISOString(),
    });
  }

  /**
   * One account, re-sealed, under its own id and name; false when its home
   * already holds another account by that name, which is left to its owner.
   */
  protected async copy(row: LegacyAgentAccount): Promise<boolean> {
    const clash = await this.accounts.findOne({
      where: { projectId: { eq: row.projectId }, name: { eq: row.name } },
    });
    if (clash) {
      this.log.warn("agent account not copied: its name is taken", {
        accountId: row.id,
        projectId: row.projectId,
      });
      return false;
    }
    // A secret this instance cannot open (sealed under another APP_SECRET,
    // say a database copied from another instance) is left to its owner:
    // the row stays open, and the other rows are copied. Throwing here would
    // fail the whole run, and every agent account read waits on it.
    let secret: string;
    try {
      secret = await this.seal.open(
        row.secret,
        AgentAccountBackfill.LEGACY_PURPOSE,
      );
    } catch {
      this.log.warn("agent account not copied: its secret cannot be opened", {
        accountId: row.id,
        projectId: row.projectId,
      });
      return false;
    }
    const created = await this.accounts
      .create({
        id: row.id,
        createdAt: String(row.createdAt) as never,
        projectId: row.projectId,
        ...(row.createdBy ? { createdBy: row.createdBy } : {}),
        name: row.name,
        provider: row.agent,
        capabilities: ["agent"],
        config: { kind: row.kind },
        secret: await this.seal.seal(
          secret,
          CredentialSealService.ACCOUNTS_PURPOSE,
        ),
        secretKeyVersion: CredentialSealService.KEY_VERSION,
        hint: row.hint,
        status: "active",
        ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
      })
      .then(
        () => true,
        async (error: unknown) => {
          // Another process copied it first, on the same first boot: its run
          // makes the links and closes the row.
          if (await this.accounts.findById(row.id)) return false;
          throw error;
        },
      );
    return created;
  }
}
