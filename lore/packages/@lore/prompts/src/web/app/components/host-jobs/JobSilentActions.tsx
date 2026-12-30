import { Button, useToast } from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import type { HostJobResource } from "@lore/core/schemas";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { useCancelJob } from "./useCancelJob.ts";

export interface JobSilentActionsProps {
  job: HostJobResource;
  onChanged?: () => void;
}

/**
 * What a member can do about a job that writes nothing (#Q6544): wake it up,
 * when its agent reads messages as it runs, or stop it, asked first.
 */
const JobSilentActions = (props: JobSilentActionsProps) => {
  const { tr } = useI18n();
  const api = useClient<HostJobController>();
  const toaster = useToast();
  const cancel = useCancelJob(() => props.onChanged?.());
  const poke = useAction(
    {
      handler: async () => {
        await api.pokeJob({ params: { jobId: props.job.id }, body: {} });
        toaster.success(tr("jobs.silent.poked"));
        props.onChanged?.();
      },
    },
    [api, props.job.id, props.onChanged],
  );

  return (
    <span className="flex shrink-0 items-center gap-1">
      {props.job.pokeable && (
        <Button
          type="button"
          variant="outlined"
          size="xs"
          loading={poke.loading}
          disabled={poke.loading}
          onClick={() => void poke.run()}
          data-testid="job-silent-poke"
        >
          {tr("jobs.silent.poke")}
        </Button>
      )}
      <Button
        type="button"
        variant="minimal"
        size="xs"
        className="text-danger-text"
        loading={cancel.loading}
        disabled={cancel.loading}
        onClick={() => void cancel.run(props.job.id)}
        data-testid="job-silent-stop"
      >
        {tr("jobs.silent.stop")}
      </Button>
    </span>
  );
};

export default JobSilentActions;
