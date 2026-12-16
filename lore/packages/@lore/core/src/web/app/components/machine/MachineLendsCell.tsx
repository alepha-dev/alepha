import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { MachineSummary } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";

export interface MachineLendsCellProps {
  lends: MachineSummary["lends"];
}

/**
 * The projects a machine serves that the reader may read (#Q5273): their
 * avatars, four then `+n`, ringed where the machine is that project's
 * effective default Agent host.
 */
const MachineLendsCell = (props: MachineLendsCellProps) => {
  const { tr } = useI18n<I18n, "en">();
  const shown = props.lends.slice(0, 4);
  const more = props.lends.length - shown.length;
  if (!props.lends.length) return null;
  return (
    <span className="flex items-center -space-x-1" data-testid="machine-lends">
      {shown.map((project) => (
        <Tooltip key={project.id}>
          <TooltipTrigger
            render={
              <span
                className={cn(
                  "ring-card rounded-md ring-2",
                  project.defaultAgentHost && "ring-primary",
                )}
                data-testid="machine-lend"
                data-default={project.defaultAgentHost ? "true" : undefined}
              />
            }
          >
            <ProjectIcon
              fileId={project.icon}
              title={project.title}
              seed={project.slug}
              className="size-6"
            />
          </TooltipTrigger>
          <TooltipContent>
            {project.defaultAgentHost
              ? tr("machines.lends.default", { args: [project.title] })
              : project.title}
          </TooltipContent>
        </Tooltip>
      ))}
      {more > 0 && (
        <span className="text-muted-foreground ps-2 text-xs">+{more}</span>
      )}
    </span>
  );
};

export default MachineLendsCell;
