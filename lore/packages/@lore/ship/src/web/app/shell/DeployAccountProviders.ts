import { AccountProviderUiRegistry } from "@lore/core/web";
import { $inject } from "alepha";

import CloudflareAccountConfigFields from "../components/accounts/CloudflareAccountConfigFields.tsx";

/**
 * Ship's account provider in Settings > Accounts: `cloudflare`, with its
 * account id and the token template split by the capabilities ticked
 * (#Q4961). Injected from `LoreShipWeb`'s `register()`, before anything
 * reads the registry. #Q4968 removed it with the legacy host console it
 * was registered from; #Q5229 restored it on its own.
 */
export class DeployAccountProviders {
  protected readonly accountProviders = $inject(AccountProviderUiRegistry);

  constructor() {
    this.accountProviders.register({
      provider: "cloudflare",
      order: 10,
      labelKey: "accounts.provider.cloudflare",
      capabilities: ["deploy", "ingress"],
      ConfigFields: CloudflareAccountConfigFields,
      configOf: (values) => ({ accountId: textOf(values.accountId) }),
      cliFlags: (values) =>
        `--account-id ${textOf(values.accountId) || "<account-id>"}`,
    });
  }
}

/**
 * A form value as text: the account id field holds a string, or nothing yet.
 */
const textOf = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";
