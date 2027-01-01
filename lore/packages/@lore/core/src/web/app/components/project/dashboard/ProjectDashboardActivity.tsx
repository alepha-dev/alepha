import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { History } from "lucide-react";

import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";

/**
 * The way to the Activity page (#Q6830), which has no sidebar entry: an icon
 * at the end of the dashboard's bar, for everyone who reads the board. A link,
 * so it opens in a new tab like any other.
 */
const ProjectDashboardActivity = () => {
  const { tr } = useI18n();
  const router = useRouter();
  const [project] = useStore(currentProjectAtom);
  if (!project) return null;
  const label = tr("project.menu.activity");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="minimal"
            size="icon-sm"
            href={router.path("projectActivity", {
              params: { projectSlug: project.slug ?? "" },
            })}
            aria-label={label}
            data-testid="dashboard-activity"
            className="text-muted-foreground shrink-0"
          />
        }
      >
        <History className="size-4" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
};

export default ProjectDashboardActivity;
