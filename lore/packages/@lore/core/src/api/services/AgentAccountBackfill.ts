import { $inject } from "alepha";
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
 *   project's row; the column stays, unread, until #E207.
 * - **Idempotent**: an account already in `accounts` and a row already in
 *   `account_projects` are left as they are, so a second run writes
 *   nothing, and a run cut short is finished by the next.
 * - **Active rows only**: a revoked account is not copied.
 *
 * {@link ensure} runs it once per process before the first agent account
 * is read; the nightly `accounts.backfill-agents` job runs it again.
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
      if (!present.has(row.id)) {
        if (!(await this.copy(row))) continue;
        copied += 1;
      }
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
    const secret = await this.seal.open(
      row.secret,
      AgentAccountBackfill.LEGACY_PURPOSE,
    );
    await this.accounts.create({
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
    });
    return true;
  }
}
