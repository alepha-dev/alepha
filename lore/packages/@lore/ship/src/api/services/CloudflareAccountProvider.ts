import {
  type AccountVerification,
  type AccountVerifyInput,
  AccountProviderRegistry,
} from "@lore/core/api";
import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import { CloudflareProbeService } from "./CloudflareProbeService.ts";
import { CloudflareTunnelApi } from "./CloudflareTunnelApi.ts";
import { HostCloudflareService } from "./HostCloudflareService.ts";

/**
 * The `cloudflare` account provider (#Q4959, epic #E206): a Cloudflare API
 * token and the account it names, serving `deploy` (Workers copies) and
 * `ingress` (a machine's tunnel and DNS). Cloudflare `agent` is deferred
 * until a runner consumes it.
 *
 * Its verification is `HostCloudflareService.check`, not a copy of it: the
 * `cfat_` account-token branch, the transport failures read as
 * `inconclusive`, and the permission probes, narrowed to the ones the
 * account's capabilities need (`CAPABILITY_PROBES`). On top of them:
 *
 * - `ingress` with `zones` in its config proves `DNS: Edit` in each zone
 *   (`CloudflareTunnelApi.canEditDns`), the zone-scoped permission no
 *   account probe reaches;
 * - `deploy` reads the account's workers.dev subdomain into the config,
 *   where error `10007` means the account never registered one, not a
 *   missing permission;
 * - the account's name, from the account probe's own answer, goes into the
 *   config, so a list can show it;
 * - `expires_on` becomes the account's `expiresAt`.
 *
 * The subdomain and the zones are read together, once the token has passed
 * (#Q6224); when several zones refuse, the first in the config is named.
 *
 * Registers itself with core's `AccountProviderRegistry`: nothing injects it.
 */
export class CloudflareAccountProvider {
  /**
   * Cloudflare's "no workers.dev subdomain registered" error.
   */
  public static readonly NO_SUBDOMAIN = 10007;

  protected readonly registry = $inject(AccountProviderRegistry);
  protected readonly cloudflare = $inject(HostCloudflareService);
  protected readonly probes = $inject(CloudflareProbeService);
  protected readonly tunnels = $inject(CloudflareTunnelApi);

  constructor() {
    this.registry.register({
      id: "cloudflare",
      label: "Cloudflare",
      capabilities: ["deploy", "ingress"],
      secret: "required",
      config: (config) => this.configOf(config),
      validateSecret: (secret) => {
        if (!/^[A-Za-z0-9_-]{20,200}$/.test(secret)) {
          throw new BadRequestError(
            "A Cloudflare API token is 20 to 200 letters, digits, dashes or underscores",
          );
        }
      },
      verify: (input) => this.verify(input),
      // A copy's Worker, database and buckets live in this Cloudflare
      // account: pointing the Lore account at another one would deploy
      // empty copies there.
      fixedConfig: ["accountId"],
    });
  }

  /**
   * The config a Cloudflare account keeps: its 32-hex account id, required,
   * and what verification or the owner added (its name, its zones, the
   * default zone, its workers.dev subdomain).
   */
  public configOf(config: Record<string, unknown>): Record<string, unknown> {
    const accountId =
      typeof config.accountId === "string" ? config.accountId.trim() : "";
    if (!/^[0-9a-f]{32}$/.test(accountId)) {
      throw new BadRequestError(
        "A Cloudflare account needs its account id: 32 hexadecimal characters, from the dashboard's Account home",
      );
    }
    const zones = Array.isArray(config.zones)
      ? config.zones.flatMap((zone: unknown) => {
          const it = zone as { id?: unknown; name?: unknown };
          return typeof it?.id === "string" && /^[0-9a-f]{32}$/.test(it.id)
            ? [
                {
                  id: it.id,
                  ...(typeof it.name === "string" ? { name: it.name } : {}),
                },
              ]
            : [];
        })
      : undefined;
    return {
      accountId,
      ...(typeof config.accountName === "string"
        ? { accountName: config.accountName }
        : {}),
      ...(zones?.length ? { zones } : {}),
      ...(typeof config.defaultZoneId === "string"
        ? { defaultZoneId: config.defaultZoneId }
        : {}),
      ...(typeof config.subdomain === "string"
        ? { subdomain: config.subdomain }
        : {}),
    };
  }

  /**
   * Proves the token for the account's capabilities; see the class doc.
   */
  public async verify(input: AccountVerifyInput): Promise<AccountVerification> {
    const token = input.secret;
    const accountId =
      typeof input.config.accountId === "string" ? input.config.accountId : "";
    if (!token) {
      return { status: "invalid", message: "This account holds no token" };
    }
    const keys = [
      ...new Set(
        input.capabilities.flatMap(
          (it) => HostCloudflareService.CAPABILITY_PROBES[it] ?? [],
        ),
      ),
    ];
    const check = await this.cloudflare.check({ accountId, token }, keys);
    if (check.outcome === "inconclusive") {
      return { status: "inconclusive", message: check.message };
    }
    if (check.outcome === "failed") {
      return { status: "invalid", message: check.message };
    }
    const zones =
      input.capabilities.includes("ingress") &&
      Array.isArray(input.config.zones)
        ? (input.config.zones as Array<{ id: string; name?: string }>)
        : [];
    const [subdomain, editable] = await Promise.all([
      input.capabilities.includes("deploy")
        ? this.probes.get(`/accounts/${accountId}/workers/subdomain`, token)
        : undefined,
      Promise.all(zones.map((it) => this.tunnels.canEditDns(token, it.id))),
    ]);
    const refused = zones.find((_, index) => !editable[index]);
    if (refused) {
      return {
        status: "invalid",
        message: `This token cannot edit DNS in ${refused.name ?? refused.id}. Add "Zone: DNS: Edit" for it and try again.`,
        ...(check.expiresAt ? { expiresAt: check.expiresAt } : {}),
      };
    }
    const config: Record<string, unknown> = {};
    if (check.accountName !== undefined) {
      config.accountName = check.accountName;
    }
    // 10007 is an account with no workers.dev subdomain, and any other
    // refusal here was proved otherwise by the workers probe: neither
    // refuses the token.
    if (subdomain?.ok && typeof subdomain.result?.subdomain === "string") {
      config.subdomain = subdomain.result.subdomain;
    }
    return {
      status: "active",
      ...(check.expiresAt ? { expiresAt: check.expiresAt } : {}),
      config,
    };
  }
}
