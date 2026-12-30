import { useFileSource, useInject, useQuery } from "alepha/react";

import { ProjectIconColor } from "../../services/ProjectIconColor.ts";
import { projectAccentColor } from "../shared/projectMonogram.ts";

/**
 * The colour of the project sidebar's glow, or `undefined` for the theme's
 * `--primary`, which `main.css` falls back to.
 *
 * - Without an icon, the monogram's own colour (#Q5477).
 * - With one, the icon's dominant colour (#Q6584). While it is not read yet,
 *   or when it has none, `undefined`: never the monogram's colour, which
 *   could clash with the logo (#Q5513).
 */
export const useProjectGlow = (project?: {
  slug: string;
  icon?: string | null;
}): string | undefined => {
  const colors = useInject(ProjectIconColor);
  const icon = project?.icon ?? undefined;
  // The URL the sidebar's own `ProjectIcon` draws, so one request serves both.
  const src = useFileSource(icon ? `/api/public/files/${icon}` : undefined);
  const read = useQuery(
    {
      enabled: src !== undefined,
      key: ["project-icon-color", icon],
      // A new icon is a new file id: a colour read once never changes.
      staleTime: [1, "day"],
      // An icon that fails to load leaves the theme's colour. Caught here, not
      // in `onError`: a failed query is reported to the Errors inbox as a
      // crash, and a missing picture is none.
      handler: () => colors.of(src as string).catch(() => null),
    },
    [colors, src],
  );
  if (!project) return undefined;
  return icon ? (read.data ?? undefined) : projectAccentColor(project.slug);
};
