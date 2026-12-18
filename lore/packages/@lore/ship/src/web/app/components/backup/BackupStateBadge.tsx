import { Badge } from "@alepha/ui";
import { type I18nProvider, useI18n } from "alepha/react/i18n";

export interface BackupStateBadgeProps {
  state: string;
}

export const BackupStateBadge = (props: BackupStateBadgeProps) => {
  const { state } = props;
  const { tr } = useI18n();
  const variant =
    state === "ok"
      ? "secondary"
      : state === "failing" || state === "restore-pending"
        ? "destructive"
        : "outline";
  const key = STATE_LABELS[state];
  return <Badge variant={variant}>{key ? tr(key) : state}</Badge>;
};

type TrKey = Parameters<I18nProvider["tr"]>[0];

const STATE_LABELS: Record<string, TrKey> = {
  ok: "backup.state.ok",
  stale: "backup.state.stale",
  failing: "backup.state.failing",
  never: "backup.state.never",
  off: "backup.state.off",
  unconfigured: "backup.state.unconfigured",
  "restore-pending": "backup.state.restorePending",
};

export default BackupStateBadge;
