import { TimeAgo } from "@alepha/ui";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { AccountQuotaWindow } from "../../../../../api/schemas/accountQuotaWindowSchema.ts";
import type { HostJobToolQuota } from "../../../../../api/schemas/hostInventoryJobsSchema.ts";
import type { I18n } from "../../../services/I18n.ts";
import { AgentQuotaBar } from "../../shared/AgentQuotaBar.tsx";

export interface AccountQuotaCellProps {
  quota?: AccountQuotaWindow[];
}

/**
 * An agent account's quota on the Accounts page (#Q5010): the same bars as
 * a host's sign-in, read from the account's last jobs, so said "as of" the
 * last report. A window past its reset shows as reset; a rejected one still
 * ahead says until when the account is refused.
 */
const AccountQuotaCell = (props: AccountQuotaCellProps) => {
  const { tr } = useI18n<I18n, "en">();
  const dateTime = useInject(DateTimeProvider);
  const windows = props.quota ?? [];
  if (windows.length === 0) return null;
  const now = dateTime.nowMillis();
  const reset = (window: AccountQuotaWindow) =>
    window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now;

  const bars: HostJobToolQuota[] = windows
    .filter((it) => it.utilization !== undefined || reset(it))
    .map((it) => ({
      label: windowLabel(it.window),
      usedPercent: reset(it) ? 0 : Math.round((it.utilization ?? 0) * 100),
      ...(it.resetsAt && !reset(it) ? { resetsAt: it.resetsAt } : {}),
    }));
  const limitedUntil = windows
    .filter((it) => it.status === "rejected" && it.resetsAt && !reset(it))
    .map((it) => it.resetsAt as string)
    .sort()
    .at(-1);
  const asOf = windows
    .map((it) => it.seenAt)
    .sort()
    .at(-1);

  return (
    <span className="flex flex-col gap-0.5" data-testid="account-quota">
      {limitedUntil ? (
        <span
          className="text-danger-text text-xs font-medium"
          data-testid="account-quota-limited"
        >
          {tr("accounts.quota.limited", {
            args: [dateTime.of(limitedUntil).format("lll")],
          })}
        </span>
      ) : (
        <AgentQuotaBar quota={bars} />
      )}
      {asOf && (
        <span className="text-muted-foreground/80 text-xs">
          {tr("accounts.quota.asOf")} <TimeAgo value={asOf} />
        </span>
      )}
    </span>
  );
};

/**
 * `five_hour` reads 5h and `seven_day` 7d, as the host bars say; a
 * per-model window keeps its model (`seven_day_opus`, 7d opus). A Copilot
 * account's `monthly` reads month (#Q5257).
 */
const windowLabel = (window: string): string =>
  window
    .replace(/^five_hour/, "5h")
    .replace(/^seven_day/, "7d")
    .replace(/^monthly$/, "month")
    .replace(/_/g, " ")
    .trim();

export default AccountQuotaCell;
