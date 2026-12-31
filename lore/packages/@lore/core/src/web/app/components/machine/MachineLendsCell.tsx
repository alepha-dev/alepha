import { Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";

import type { MachineSummary } from "../../../../api/schemas/machineResourceSchema.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";

export interface MachineLendsCellProps {
  lends: MachineSummary["lends"];
}

/**
 * The projects a machine serves that the reader may read (#Q5273): their
 * avatars, four then `+n`.
 */
const MachineLendsCell = (props: MachineLendsCellProps) => {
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
                className="ring-card rounded-md ring-2"
                data-testid="machine-lend"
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
          <TooltipContent>{project.title}</TooltipContent>
        </Tooltip>
      ))}
      {more > 0 && (
        <span className="text-muted-foreground ps-2 text-xs">+{more}</span>
      )}
    </span>
  );
};

export default MachineLendsCell;
