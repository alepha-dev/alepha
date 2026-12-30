import { cn } from "@alepha/ui";
import type { ChatMessageResource } from "@lore/chat/schemas";
import { InspectorSection, LiveFormat } from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useMemo } from "react";

import { useElapsed } from "../cards/useElapsed.ts";
import {
  type SessionActivityKind,
  SessionActivityReader,
} from "./SessionActivityReader.ts";

export interface SessionActivitySectionProps {
  messages: ReadonlyArray<ChatMessageResource>;
  /**
   * The job still runs: its last part grows.
   */
  live: boolean;
  separator?: boolean;
}

/**
 * The inspector's bar of where a job's time went (#Q6544): thinking, running
 * commands, waiting on them.
 */
const SessionActivitySection = (props: SessionActivitySectionProps) => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const startedAt = props.messages.find((it) => it.agentRun?.startedAt)
    ?.agentRun?.startedAt;
  // Every five seconds: the bar is minutes long.
  const elapsed = useElapsed(startedAt, props.live, 5);
  const activity = useMemo(
    () => SessionActivityReader.read(props.messages, dateTime.nowMillis()),
    [props.messages, elapsed, dateTime],
  );
  if (!activity) return null;
  const label: Record<SessionActivityKind, string> = {
    thinking: tr("assistant.live.thinking"),
    commands: tr("assistant.activity.commands"),
    waiting: tr("assistant.activity.waiting"),
  };

  return (
    <InspectorSection
      title={tr("assistant.activity.title")}
      separator={props.separator}
      action={
        <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
          {LiveFormat.elapsed(activity.totalMs)}
        </span>
      }
    >
      <div data-testid="session-activity" className="py-1">
        <div className="flex h-3 gap-px overflow-hidden rounded-sm">
          {activity.parts.map((part, index) => (
            <span
              // A part's place is its identity.
              key={index}
              title={`${label[part.kind]} ${LiveFormat.elapsed(part.ms)}`}
              className={cn(
                "relative min-w-px overflow-hidden",
                LOOKS[part.kind],
                props.live &&
                  index === activity.parts.length - 1 &&
                  part.kind !== "waiting" &&
                  "lore-live-sweep",
              )}
              style={{ flexGrow: part.ms, flexBasis: 0 }}
            />
          ))}
        </div>
        <dl className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {KINDS.filter((kind) => activity.totals[kind] >= 1000).map((kind) => (
            <div key={kind} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn("size-2 rounded-[2px]", LOOKS[kind])}
              />
              <dt className="text-muted-foreground">{label[kind]}</dt>
              <dd className="tabular-nums">
                {LiveFormat.minutes(activity.totals[kind])}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </InspectorSection>
  );
};

const KINDS: SessionActivityKind[] = ["thinking", "commands", "waiting"];

const LOOKS: Record<SessionActivityKind, string> = {
  thinking: "bg-primary",
  commands: "bg-primary/40",
  waiting: "bg-muted-foreground/15 lore-live-waiting",
};

export default SessionActivitySection;
