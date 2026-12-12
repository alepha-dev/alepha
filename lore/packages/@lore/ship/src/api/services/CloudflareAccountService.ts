import { AccountService } from "@lore/core/api";
import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

/**
 * Cloudflare credentials for `ingress`, read from accounts (#Q4959, epic
 * #E206): what a machine's tunnel and DNS are written with once #E205 moves
 * them off hosts. `HostFrontDoorService` keeps reading its host until #E207.
 */
export class CloudflareAccountService {
  protected readonly accounts = $inject(AccountService);

  /**
   * The token, Cloudflare account id and zones a project's `ingress` writes
   * with: the account `ref` names (its id or name), else the project's
   * default for `ingress`. Refused when none serves it, or when it is
   * revoked, expired, not lent with `ingress`, or not a Cloudflare account.
   */
  public async ingressCredential(
    projectId: number,
    ref?: string,
  ): Promise<{
    accountId: string;
    apiToken: string;
    cloudflareAccountId: string;
    zones: Array<{ id: string; name?: string }>;
    defaultZoneId?: string;
  }> {
    const account = ref
      ? (await this.accounts.find(projectId, ref)).account
      : await this.accounts.defaultFor(projectId, "ingress");
    if (!account) {
      throw new BadRequestError(
        "No Cloudflare account serves ingress in this project. Add one in Settings > Accounts.",
      );
    }
    const refusal = await this.accounts.refusalFor(
      projectId,
      { id: account.id, name: account.name },
      "ingress",
    );
    if (refusal) {
      throw new BadRequestError(refusal);
    }
    if (account.provider !== "cloudflare") {
      throw new BadRequestError(
        `The account '${account.name}' is not a Cloudflare account.`,
      );
    }
    const apiToken = await this.accounts.secretOf(account);
    const cloudflareAccountId =
      typeof account.config.accountId === "string"
        ? account.config.accountId
        : "";
    if (!apiToken || !cloudflareAccountId) {
      throw new BadRequestError(
        `The account '${account.name}' holds no token or names no Cloudflare account.`,
      );
    }
    await this.accounts.touch(account.id);
    const zones = Array.isArray(account.config.zones)
      ? (account.config.zones as Array<{ id: string; name?: string }>)
      : [];
    return {
      accountId: account.id,
      apiToken,
      cloudflareAccountId,
      zones,
      ...(typeof account.config.defaultZoneId === "string"
        ? { defaultZoneId: account.config.defaultZoneId }
        : {}),
    };
  }
}
