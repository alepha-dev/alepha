import { CredentialSealService } from "@lore/core/api";
import {
  accountProjects,
  accounts,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

/**
 * Where a spec's copy deploys: a machine lent to its project, or a Cloudflare
 * account serving `deploy` there, written straight to their tables. Inject it
 * before `start()`, like every repository bag.
 */
export class DeployTargetRows {
  public readonly machines = $repository(machines);
  public readonly loans = $repository(machineProjects);
  public readonly accounts = $repository(accounts);
  public readonly accountLinks = $repository(accountProjects);
  protected readonly seal = $inject(CredentialSealService);

  /**
   * A machine homed in and lent to the project, running apps.
   */
  public async machine(projectId: number) {
    const machine = await this.machines.create({
      projectId,
      slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
      config: { apps: { enabled: true } },
    });
    await this.loans.create({ machineId: machine.id, projectId });
    return machine;
  }

  /**
   * A verified Cloudflare account the project holds, serving `deploy`.
   */
  public async cloudflareAccount(
    projectId: number,
    options: { token?: string; accountId?: string } = {},
  ) {
    const account = await this.accounts.create({
      projectId,
      name: `cf-${crypto.randomUUID().slice(0, 6)}`,
      provider: "cloudflare",
      capabilities: ["deploy"],
      config: { accountId: options.accountId ?? "acct-1" },
      secret: await this.seal.seal(
        options.token ?? "cf-token",
        CredentialSealService.ACCOUNTS_PURPOSE,
      ),
      secretKeyVersion: CredentialSealService.KEY_VERSION,
      status: "active",
    });
    await this.accountLinks.create({
      accountId: account.id,
      projectId,
      defaultFor: [],
    });
    return account;
  }
}
