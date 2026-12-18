import type {
  HostBackupCommandBody,
  HostCommandResource,
} from "@lore/core/schemas";
import type { I18nProvider } from "alepha/react/i18n";

type Tr = I18nProvider["tr"];

export interface BackupOutcome {
  kind: HostBackupCommandBody["kind"];
  command: HostCommandResource;
  result?: unknown;
}

export interface BackupCommandOutcomeProps {
  outcome: BackupOutcome;
  busy: boolean;
  tr: Tr;
}

const BackupCommandOutcome = (props: BackupCommandOutcomeProps) => {
  const { outcome, tr } = props;
  const { command } = outcome;
  const status =
    command.status === "done"
      ? tr("backup.command.done")
      : command.status === "failed"
        ? tr("backup.command.failed")
        : props.busy
          ? tr("backup.command.waiting")
          : tr("backup.command.later");
  return (
    <div className="flex flex-col gap-1" data-testid="backup-outcome">
      <p>
        <span className="font-medium">{outcome.kind}</span>
        {" · "}
        {status}
      </p>
      {/* Bay's own sentence, untranslated, so this screen and the box read
          the same. */}
      {command.reason && (
        <p className="text-muted-foreground font-mono text-xs">
          {command.reason}
        </p>
      )}
      {outcome.result !== undefined && outcome.kind !== "backups-list" && (
        <pre className="bg-muted max-h-64 overflow-auto rounded p-2 text-xs">
          {JSON.stringify(outcome.result, null, 2)}
        </pre>
      )}
    </div>
  );
};

export default BackupCommandOutcome;
