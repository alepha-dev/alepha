import { cn, textLinkUnderlineClassName } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import {
  type AccountProviderConfigFieldsProps,
  loreDocsUrl,
  OutboundLink,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Fingerprint } from "lucide-react";

import { cloudflareTokenTemplateUrl } from "../../../../api/schemas/cloudflareTokenTemplate.ts";

/**
 * What a Cloudflare account's create asks for beyond a name and a token
 * (#Q4961, epic #E206): its account id, and the link that mints a token
 * holding the permissions of the capabilities ticked, and those only (a
 * token for ingress needs no Workers permission). Ship's, registered on
 * core's `AccountProviderUiRegistry` by `DeployAccountProviders`.
 *
 * #Q4968 deleted it with the legacy hosts it sat beside, and with it the
 * only way to add a Cloudflare account from the browser; #Q5229 brought it
 * back.
 */
export type CloudflareAccountConfigFieldsProps =
  AccountProviderConfigFieldsProps;

const CloudflareAccountConfigFields = (
  props: CloudflareAccountConfigFieldsProps,
) => {
  const { tr } = useI18n();
  return (
    <div className="flex flex-col gap-1">
      <Control
        input={props.form.input.accountId}
        label={tr("accounts.cloudflare.accountId")}
        description={tr("accounts.cloudflare.accountId.hint")}
        icon={Fingerprint}
        placeholder={tr("accounts.cloudflare.accountId.placeholder")}
        disabled={props.busy}
        clearable={false}
        inputProps={{ "data-testid": "account-add-cloudflare-id" }}
      />
      <span className="text-muted-foreground flex flex-col gap-1 text-xs">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <OutboundLink
            href={cloudflareTokenTemplateUrl(props.capabilities)}
            className={cn(textLinkUnderlineClassName, "hover:text-foreground")}
            data-testid="account-add-mint"
          >
            {tr("accounts.addDialog.mint")}
          </OutboundLink>
          <OutboundLink
            href={loreDocsUrl("ship-cloudflare-token")}
            className={cn(textLinkUnderlineClassName, "hover:text-foreground")}
          >
            {tr("accounts.cloudflare.guide")}
          </OutboundLink>
        </span>
        <span>{tr("accounts.addDialog.mintScope")}</span>
      </span>
    </div>
  );
};

export default CloudflareAccountConfigFields;
