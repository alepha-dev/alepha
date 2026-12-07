import { useDialog } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { OwnedHostResource } from "../../../../api/schemas/ownedHostResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";

/**
 * The one confirmation before a host is deleted (#Q4792), shared by the
 * host drawer, a bay host's console and the row menu of Settings > Hosts.
 *
 * It says what deleting does NOT do, because the intuitive reading is the
 * opposite: nothing is undeployed, and a provisioned server outlives the
 * delete (#Q3167), since Lore holds no provider key and only the CLI can
 * terminate it. Resolves true when the user confirms.
 */
export const useConfirmHostDelete = (): ((
  host: Pick<OwnedHostResource, "slug" | "provider" | "providerServerId">,
) => Promise<boolean>) => {
  const { tr } = useI18n<I18n, "en">();
  const dialog = useDialog();
  return (host) =>
    dialog.confirm({
      title: tr("account.hosts.delete.confirmTitle", { args: [host.slug] }),
      description: host.providerServerId
        ? tr("account.hosts.delete.confirmProvisioned", {
            args: [host.providerServerId, host.provider ?? "", host.slug],
          })
        : tr("account.hosts.delete.confirmDescription"),
      confirmLabel: tr("account.hosts.delete.confirm"),
      destructive: true,
    });
};
