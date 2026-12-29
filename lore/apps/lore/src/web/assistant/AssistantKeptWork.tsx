import { cn } from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { useI18n } from "alepha/react/i18n";
import { HardDrive, Trash2 } from "lucide-react";

export interface AssistantKeptWorkProps {
  kept?: AssistantSessionResource["kept"];
}

/**
 * What a session that writes has not pushed (#Q6492), above its composer:
 * how much, on which host when it is not the session's any more, and the day
 * it is deleted, or that it was.
 */
const AssistantKeptWork = (props: AssistantKeptWorkProps) => {
  const { tr, l } = useI18n();
  if (!props.kept?.length) return null;

  const commits = (count: number) =>
    count === 1
      ? tr("assistant.kept.commits.one")
      : tr("assistant.kept.commits.many", { args: [String(count)] });
  const changes = (count: number) =>
    count === 1
      ? tr("assistant.kept.changes.one")
      : tr("assistant.kept.changes.many", { args: [String(count)] });

  return props.kept.map((it, index) => {
    const deleted = it.state === "deleted";
    const what =
      [
        ...(it.commits ? [commits(it.commits)] : []),
        ...(it.changes ? [changes(it.changes)] : []),
      ].join(", ") ||
      (it.unread ? tr("assistant.kept.unread") : tr("assistant.kept.work"));
    const day = it.deletesAt && l(it.deletesAt, { date: "ll" });
    const until = deleted
      ? tr("assistant.kept.deleted", { args: [day ?? ""] })
      : it.state === "forever"
        ? tr("assistant.kept.forever")
        : day
          ? tr("assistant.kept.until", { args: [day] })
          : tr("assistant.kept.kept");
    const where = it.here
      ? undefined
      : it.machine
        ? tr("assistant.kept.elsewhere", { args: [it.machine] })
        : tr("assistant.kept.elsewhereUnknown");
    const Icon = deleted ? Trash2 : HardDrive;
    return (
      <div
        // Entries have no id, and their order is the session's own.
        key={index}
        data-testid="assistant-kept-work"
        data-state={it.state}
        className="bg-hover-weak flex items-start gap-2 rounded-md px-2 py-1 text-xs"
      >
        <Icon
          aria-hidden="true"
          className={cn(
            "mt-px size-3.5 shrink-0",
            deleted ? "text-muted-foreground" : "text-warning-text",
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="font-medium">
            {what}
            {where ? ` ${where}` : ""}
          </span>
          <span className="text-muted-foreground">
            {" · "}
            {until}
            {it.here && !deleted ? ` ${tr("assistant.kept.push")}` : ""}
          </span>
        </span>
      </div>
    );
  });
};

export default AssistantKeptWork;
