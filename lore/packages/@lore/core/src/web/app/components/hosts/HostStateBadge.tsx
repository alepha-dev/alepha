import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { CircleDot } from "lucide-react";

import type { I18n } from "../../services/I18n.ts";

export interface HostStateBadgeProps {
  type: "bay" | "cloudflare";
  online?: boolean;
  credentialStatus?: "valid" | "invalid";
}

/**
 * Online or offline for a Bay host; connected or invalid for a Cloudflare
 * host (#Q4010, #Q4920). A Cloudflare account never connects over a socket, so
 * `online` says nothing about one: whether its credential still works does
 * (#1630), matching the Dashboard Hosts card. Shared by Admin > Hosts and the
 * project's Hosts tab (#Q4047).
 */
const HostStateBadge = (props: HostStateBadgeProps) => {
  const { tr } = useI18n<I18n, "en">();
  const isCloudflare = props.type === "cloudflare";
  const ok = isCloudflare
    ? props.credentialStatus === "valid"
    : props.online === true;
  const label = isCloudflare
    ? ok
      ? tr("hosts.connected")
      : tr("hosts.invalid")
    : ok
      ? tr("hosts.online")
      : tr("hosts.offline");
  const tone = ok ? "success" : isCloudflare ? "danger" : "neutral";
  return (
    <Badge variant="tint" tone={tone} data-testid="host-state">
      <CircleDot className="size-3" aria-hidden="true" />
      {label}
    </Badge>
  );
};

export default HostStateBadge;
