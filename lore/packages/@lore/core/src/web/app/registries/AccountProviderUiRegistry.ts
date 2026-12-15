import { AlephaError } from "alepha";
import type { ComponentType } from "react";

import GitLabAccountConfigFields from "../components/project/settings/GitLabAccountConfigFields.tsx";

/**
 * What Settings > Accounts knows of each provider (#Q4961, epic #E206):
 * its label, the capabilities it can serve, the kinds of secret it takes,
 * and the fields its create asks for beyond a name and a secret.
 *
 * Core registers the agent providers (`claude`, `copilot`) and the code
 * ones (`github`, `gitlab`, #Q4972); Ship registers
 * `cloudflare` from `LoreShipWeb`'s `register()`, so its token template
 * stays beside the probes it is pinned to. It freezes on first read, as
 * `HostTypeUiRegistry` does: register at boot, never later.
 */
export class AccountProviderUiRegistry {
  protected readonly entries: AccountProviderUi[] = [
    {
      provider: "claude",
      order: 20,
      labelKey: "accounts.provider.claude",
      capabilities: ["agent"],
      kinds: ["subscription", "api_key"],
    },
    {
      provider: "copilot",
      order: 30,
      labelKey: "accounts.provider.copilot",
      capabilities: ["agent"],
      kinds: ["github_token"],
    },
    {
      provider: "github",
      order: 40,
      labelKey: "accounts.provider.github",
      capabilities: ["code"],
      install: true,
    },
    {
      provider: "gitlab",
      order: 50,
      labelKey: "accounts.provider.gitlab",
      capabilities: ["code"],
      ConfigFields: GitLabAccountConfigFields,
      configOf: (values) => ({
        ...(typeof values.baseUrl === "string" && values.baseUrl.trim()
          ? { baseUrl: values.baseUrl.trim() }
          : {}),
        tokenScope:
          typeof values.tokenScope === "string" && values.tokenScope
            ? values.tokenScope
            : "project",
      }),
      cliFlags: (values) =>
        [
          typeof values.baseUrl === "string" && values.baseUrl.trim()
            ? `--base-url ${values.baseUrl.trim()}`
            : "",
          typeof values.tokenScope === "string" &&
          values.tokenScope &&
          values.tokenScope !== "project"
            ? `--token-scope ${values.tokenScope}`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
    },
  ];
  protected frozen = false;

  public register(entry: AccountProviderUi): void {
    if (this.frozen) {
      throw new AlephaError(
        `Account provider '${entry.provider}' registered after the providers were first read`,
      );
    }
    this.entries.push(entry);
  }

  public all(): readonly AccountProviderUi[] {
    this.frozen = true;
    return [...this.entries].sort((a, b) => a.order - b.order);
  }

  public get(provider: string): AccountProviderUi | undefined {
    return this.all().find((entry) => entry.provider === provider);
  }
}

export interface AccountProviderUi {
  provider: string;
  order: number;
  labelKey: string;
  /**
   * The capabilities it can serve, the create's checkboxes.
   */
  capabilities: readonly string[];
  /**
   * The kinds of secret it takes, `config.kind`: a segmented choice when
   * there are two. None for a provider with one kind of secret.
   */
  kinds?: readonly string[];
  /**
   * Added through the forge's own install flow, never a pasted secret
   * (GitHub, #Q4970): the dialog offers the install button instead of the
   * form.
   */
  install?: boolean;
  /**
   * What its create asks for beyond a name, a kind and a secret, written
   * into `config` under the field's own name.
   */
  ConfigFields?: ComponentType<AccountProviderConfigFieldsProps>;
  /**
   * The `config` the create sends, read from the form's values.
   */
  configOf?: (values: Record<string, unknown>) => Record<string, unknown>;
  /**
   * The `lore account create` flags that add the same account.
   */
  cliFlags?: (values: Record<string, unknown>) => string;
}

export interface AccountProviderConfigFieldsProps {
  form: { input: Record<string, any> };
  busy: boolean;
  /**
   * The capabilities ticked so far, for a token template split by them.
   */
  capabilities: readonly string[];
}
