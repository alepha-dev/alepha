import { AccountProviderUiRegistry, I18n } from "@lore/core/web";
import { ShipI18n } from "@lore/ship/web";
import { cleanup, render } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { cloudflareTokenTemplateUrl } from "../src/api/schemas/cloudflareTokenTemplate.ts";
import { DeployAccountProviders } from "../src/web/app/shell/DeployAccountProviders.ts";

/**
 * Settings > Accounts offers Cloudflare again (#Q5229): Ship registers the
 * provider, with its account id field and the link that mints a token for
 * the capabilities ticked.
 */
const boot = async () => {
  const alepha = Alepha.create()
    .with(AlephaReact)
    .with(AlephaReactI18n)
    .with(I18n)
    .with(ShipI18n);
  alepha.inject(DeployAccountProviders);
  await alepha.start();
  await alepha.inject(I18nProvider).setLang("en");
  return alepha;
};

describe("the cloudflare account provider in Settings > Accounts", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });
  afterEach(cleanup);

  it("is registered first, for deploy and ingress, with its account id in config and on the CLI", async ({
    expect,
  }) => {
    const alepha = await boot();
    try {
      const providers = alepha.inject(AccountProviderUiRegistry).all();
      const cloudflare = providers[0];
      expect(cloudflare.provider).toBe("cloudflare");
      expect(cloudflare.capabilities).toEqual(["deploy", "ingress"]);
      expect(
        cloudflare.configOf?.({ accountId: ` ${"a".repeat(32)} ` }),
      ).toEqual({ accountId: "a".repeat(32) });
      expect(cloudflare.cliFlags?.({})).toBe("--account-id <account-id>");
    } finally {
      await alepha.stop();
    }
  });

  it("asks for the account id and links a token template for the capabilities ticked", async ({
    expect,
  }) => {
    const alepha = await boot();
    try {
      const Fields = alepha
        .inject(AccountProviderUiRegistry)
        .get("cloudflare")?.ConfigFields;
      expect(Fields).toBeDefined();
      const Host = () => {
        const form = useForm({
          schema: z.object({ accountId: z.string().optional() }),
          initialValues: { accountId: "" },
          handler: async () => {},
        });
        return Fields ? (
          <Fields
            form={form as never}
            busy={false}
            capabilities={["ingress"]}
          />
        ) : null;
      };
      const view = render(
        <AlephaContext.Provider value={alepha}>
          <Host />
        </AlephaContext.Provider>,
      );
      await view.findByText("Cloudflare account id");
      const mint = view.getByTestId("account-add-mint");
      expect(mint.textContent).toBe("Mint a token for these capabilities");
      expect(mint.getAttribute("href")).toBe(
        cloudflareTokenTemplateUrl(["ingress"]),
      );
    } finally {
      await alepha.stop();
    }
  });
});
