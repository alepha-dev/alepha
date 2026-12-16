import { BadRequestError } from "alepha/server";

import type { AccountQuotaWindow } from "../schemas/accountQuotaWindowSchema.ts";

/**
 * The providers an account may be of (#E206, folio #F1596), each with the
 * capabilities it serves. Core holds none: a module registers its own at
 * boot (`@lore/ship` the `cloudflare` provider, core's agent accounts
 * `claude` and `copilot`), since core cannot import Ship and a provider
 * knows how to check its own credential.
 *
 * `accounts.provider` and `accounts.capabilities` are plain columns: what
 * is valid is decided here, on every write, so a provider or a capability a
 * later module adds needs no migration.
 */
export class AccountProviderRegistry {
  protected readonly providers = new Map<string, AccountProvider>();

  public register(provider: AccountProvider): void {
    this.providers.set(provider.id, provider);
  }

  public get(id: string): AccountProvider | undefined {
    return this.providers.get(id);
  }

  public list(): AccountProvider[] {
    return [...this.providers.values()];
  }

  /**
   * The provider of this id, or the 400 naming the ones there are.
   */
  public require(id: string): AccountProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      const known = [...this.providers.keys()];
      throw new BadRequestError(
        `Unknown account provider "${id}"${known.length ? `: expected one of ${known.join(", ")}` : ""}`,
      );
    }
    return provider;
  }

  /**
   * The capabilities asked of a provider, checked: every one is the
   * provider's, none twice, at least one. Omitted, all of the provider's.
   */
  public capabilitiesOf(
    provider: AccountProvider,
    asked: string[] | undefined,
  ): string[] {
    if (asked === undefined) return [...provider.capabilities];
    const unique = [...new Set(asked.map((it) => it.trim()))];
    if (unique.length === 0) {
      throw new BadRequestError("An account serves at least one capability");
    }
    const foreign = unique.filter((it) => !provider.capabilities.includes(it));
    if (foreign.length) {
      throw new BadRequestError(
        `A ${provider.label} account serves ${provider.capabilities.join(", ")}, not ${foreign.join(", ")}`,
      );
    }
    return provider.capabilities.filter((it) => unique.includes(it));
  }
}

/**
 * One kind of external account.
 */
export interface AccountProvider {
  /**
   * Stored in `accounts.provider`: never renamed once rows exist.
   */
  id: string;
  /**
   * How a sentence names it ("Cloudflare", "Claude").
   */
  label: string;
  /**
   * What an account of it may serve (`agent`, `deploy`, `ingress`, ...).
   */
  capabilities: string[];
  /**
   * Whether an account holds a secret: `required` (a token), `optional`, or
   * `none` (an installation is named by its config alone).
   */
  secret: "required" | "optional" | "none";
  /**
   * Checks and normalizes the non-secret config, throwing a 400 on a bad
   * one. Absent, the config is stored as given.
   */
  config?: (
    config: Record<string, unknown>,
    capabilities: string[],
  ) => Record<string, unknown>;
  /**
   * Checks a secret's shape before it is sealed, throwing a 400. Absent,
   * any printable secret of 16 to 4096 characters with no space, quote or
   * backslash.
   */
  validateSecret?: (secret: string) => void;
  /**
   * Checks the normalized config against what it names, before an account
   * is created or its config changes, throwing a 400 (a GitLab address
   * Lore will not call, #Q5180). Runs before {@link verify}.
   */
  checkConfig?: (config: Record<string, unknown>) => Promise<void>;
  /**
   * The config keys that say WHICH account at the provider this is (a
   * Cloudflare account id). Changing one is refused while anything uses the
   * account: its resources live in the old one.
   */
  fixedConfig?: string[];
  /**
   * The config keys that never change once the account exists, used or not
   * (a GitHub installation id, #Q4970): changing one would point an account
   * created on a proof at something nobody proved.
   */
  lockedConfig?: string[];
  /**
   * Set when an account of this provider is never created from a body a
   * caller writes, only by the flow that proves the caller reaches what the
   * account names (a GitHub App installation, through GitHub's signed OAuth
   * callback, #Q4970): the refusal a plain create answers, saying where to
   * go instead.
   */
  createdThrough?: string;
  /**
   * Proves the credential against the provider, for the capabilities asked.
   * Absent, an account is `active` as created.
   */
  verify?: (input: AccountVerifyInput) => Promise<AccountVerification>;
  /**
   * Reads how much of the account's allowance is spent, from the provider
   * itself (a Copilot account's month, #Q5297): when the account is
   * created, rotated or verified, and on the quarter-hour sweep. Undefined
   * when the provider says nothing, which keeps the last windows. Absent,
   * the account's quota is only what its jobs report.
   */
  quota?: (
    input: AccountVerifyInput,
  ) => Promise<AccountQuotaWindow[] | undefined>;
}

export interface AccountVerifyInput {
  secret?: string;
  config: Record<string, unknown>;
  capabilities: string[];
}

/**
 * What a verification found. `config` merges into the stored config (an
 * account name the provider answered), `expiresAt` replaces the stored one.
 */
export interface AccountVerification {
  status: "active" | "invalid" | "inconclusive";
  message?: string;
  expiresAt?: string;
  config?: Record<string, unknown>;
}
