import { type HostJobResource, JobSilence } from "@lore/core/schemas";
import { LiveFormat } from "@lore/core/web";
import { JobSilentActions } from "@lore/prompts/web";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { TriangleAlert } from "lucide-react";

import { useElapsed } from "../cards/useElapsed.ts";

export interface SessionSilentStripProps {
  job: HostJobResource;
  onChanged?: () => void;
}

/**
 * A job that writes nothing, above the message box (#Q6544): for how long,
 * when its machine pokes it and when it stops it, and both by hand.
 */
const SessionSilentStrip = (props: SessionSilentStripProps) => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const { job } = props;
  useElapsed(job.lastEventAt ?? job.startedAt, true);
  const silence = JobSilence.read(
    { ...job, idleSeconds: job.input.idleSeconds },
    dateTime.nowMillis(),
  );
  if (!silence) return null;
  const next =
    silence.pokeInMs !== undefined
      ? tr("assistant.live.silent.pokeIn", {
          args: [LiveFormat.elapsed(silence.pokeInMs)],
        })
      : silence.stopInMs !== undefined
        ? tr("assistant.live.silent.stopIn", {
            args: [LiveFormat.elapsed(silence.stopInMs)],
          })
        : undefined;

  return (
    <div
      role="status"
      data-testid="session-silent-strip"
      className="border-warning/50 bg-warning/10 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-1.5 text-xs"
    >
      <TriangleAlert
        aria-hidden="true"
        className="text-warning-text size-3.5 shrink-0"
      />
      <span className="shrink-0 font-medium">
        {silence.poked
          ? tr("assistant.live.silent.poked")
          : tr("assistant.live.silent.title", {
              args: [LiveFormat.elapsed(silence.silentMs)],
            })}
      </span>
      {next && (
        <span className="text-muted-foreground min-w-0 truncate tabular-nums">
          {next}
        </span>
      )}
      <span className="flex-1" />
      <JobSilentActions job={job} onChanged={props.onChanged} />
    </div>
  );
};

export default SessionSilentStrip;
