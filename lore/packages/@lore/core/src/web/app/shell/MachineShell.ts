import { $inject } from "alepha";

import { ROUTES_MACHINE } from "../components/project/projectViewRoutes.ts";
import { useHomeMachinesBlocker } from "../components/project/settings/useHomeMachinesBlocker.ts";
import { ProjectBlockerRegistry } from "../registries/ProjectBlockerRegistry.ts";
import { ProjectShellRegistry } from "../registries/ProjectShellRegistry.ts";

/**
 * The machines' part of the project shell: the machine crumb at the end of a
 * console's trail, and the line that warns before deleting a project that is
 * a machine's home. Injected from `LoreCoreWeb`'s `register()`.
 */
export class MachineShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly blockers = $inject(ProjectBlockerRegistry);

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
  }
}
