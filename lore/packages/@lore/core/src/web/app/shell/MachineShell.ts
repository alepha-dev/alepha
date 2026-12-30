import { $inject } from "alepha";

import { useJobCiCards } from "../components/project/jobs/ci/useJobCiCards.tsx";
import { ROUTES_MACHINE } from "../components/project/projectViewRoutes.ts";
import { useHomeMachinesBlocker } from "../components/project/settings/useHomeMachinesBlocker.ts";
import { JobChildCardRegistry } from "../registries/JobChildCardRegistry.ts";
import { ProjectBlockerRegistry } from "../registries/ProjectBlockerRegistry.ts";
import { ProjectShellRegistry } from "../registries/ProjectShellRegistry.ts";

/**
 * The machines' part of the project shell: the machine crumb at the end of a
 * console's trail, the line that warns before deleting a project that is a
 * machine's home, and the CI runs of an agent job in its session. Injected from `LoreCoreWeb`'s `register()`.
 */
export class MachineShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly blockers = $inject(ProjectBlockerRegistry);
  protected readonly jobChildCards = $inject(JobChildCardRegistry);

  constructor() {
    // A machine's console ends its trail with the machine (#Q3408):
    // "Project > Settings > Machines > ovh". The console's tabs stay on its
    // plate, not on this bar.
    this.shell.registerCrumb({
      order: 15,
      crumb: (ctx) => {
        const slug = ctx.params.machineSlug;
        return ROUTES_MACHINE.includes(ctx.routeName) && slug
          ? {
              label: slug,
              href: ctx.path("machineOverview", {
                projectSlug: ctx.projectSlug,
                machineSlug: slug,
              }),
            }
          : undefined;
      },
    });

    // A project that is the home of a machine is not deleted (#Q3280); the
    // page says so before the click (#Q3281).
    this.blockers.register({
      key: "home-machines",
      order: 20,
      useLine: useHomeMachinesBlocker,
    });

    // The CI runs an agent job starts, on Lore CI or GitHub (#E266).
    this.jobChildCards.register({
      key: "ci",
      order: 10,
      useCards: useJobCiCards,
    });
  }
}
