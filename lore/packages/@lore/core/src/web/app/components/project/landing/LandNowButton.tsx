import { Button, useToast } from "@alepha/ui";
import { useAction, useClient, useQueryClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { GitMerge } from "lucide-react";

import type { HostJobController } from "../../../../../api/controllers/HostJobController.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";

/**
 * **Land now** (#Q5777): starts the project's `land` job without waiting
 * for the landing schedule, then reads the status bar and the jobs list
 * again. Shown in the Jobs popover of the project status bar (#Q5846).
 */
const LandNowButton = () => {
  const { tr } = useI18n();
  const toaster = useToast();
  const jobApi = useClient<HostJobController>();
  const queryClient = useQueryClient();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id;

  const landNow = useAction<[], void>(
    {
      handler: async () => {
        if (projectId === undefined) return;
        await jobApi.landNow({ params: { projectId } });
        toaster.success(tr("statusBar.landing.started"));
        queryClient.invalidate(["project-status-bar", projectId]);
        queryClient.invalidate(["host-jobs-header", projectId]);
      },
    },
    [jobApi, projectId, queryClient, toaster, tr],
  );

  return (
    <Button
      type="button"
      size="xs"
      variant="outlined"
      loading={landNow.loading}
      onClick={() => void landNow.run()}
      data-testid="landing-now"
    >
      <GitMerge className="size-3" aria-hidden />
      {tr("statusBar.landing.landNow")}
    </Button>
  );
};

export default LandNowButton;
