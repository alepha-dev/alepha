import { ProjectLoaderRegistry, hasCapability, sideRead } from "@lore/core/web";
import { $inject, Alepha } from "alepha";
import { $client } from "alepha/server/links";

import type { AppController } from "../../../api/controllers/AppController.ts";
import type { ProjectErrorController } from "../../../api/controllers/ProjectErrorController.ts";
import { currentErrorCountAtom } from "../atoms/currentErrorCountAtom.ts";
import { currentInstancesAtom } from "../atoms/currentInstancesAtom.ts";

/**
 * What Deploy reads when a project opens, registered on core's
 * `ProjectLoaderRegistry` (#E75, #Q2624): the open errors count, and the
 * deployed copies as a side read the first paint does not wait on (#Q5153).
 */
export class DeployProjectLoader {
  protected readonly alepha = $inject(Alepha);
  protected readonly loaders = $inject(ProjectLoaderRegistry);
  protected readonly appApi = $client<AppController>();
  protected readonly projectErrorApi = $client<ProjectErrorController>();

  constructor() {
    this.loaders.register({
      key: "deploy",
      order: 30,
      load: async (project) => {
        const projectId = project.id;
        // Open-error count for the sidebar badge, under the module's
        // master switch alone, deliberately *not* narrowed to "some
        // enrolled app still carries the `projectErrors` kind". An error
        // outlives the credential that filed it (`projectErrors.sigilId` is
        // `ON DELETE SET NULL` and rows survive for `retentionDays`), and
        // `ProjectView` reads this count to keep the inbox entry reachable.
        const openErrors = hasCapability(project, "ship")
          ? await this.projectErrorApi
              .countOpenProjectErrors({ params: { projectId } })
              .then((r) => r.count)
              .catch(() => 0)
          : 0;
        return () => {
          this.alepha.store.set(currentErrorCountAtom, {
            count: openErrors,
          });
        };
      },
      // The project's app instances, a side read (#Q5153): the sidebar's
      // Errors entry and Spotlight read them, the first paint does not, and
      // `listApps` held the project's batch for 290-433 ms. Every app page
      // reads them again itself. Member-readable (`listApps` is gated on
      // `project:read`, unlike every mutation). `undefined` on failure, NOT
      // `[]`: the sidebar entry, Spotlight and the Errors derivation all
      // need to tell "no apps" apart from "could not read the apps": see
      // `currentInstancesAtom`.
      deferred: async (project) => {
        const instances = hasCapability(project, "ship")
          ? await this.appApi
              // `brief`: no `behind` counts, which only the Apps table
              // shows and which read every recorded commit (#Q5169).
              .listApps(
                { params: { projectId: project.id }, query: { brief: true } },
                // Browser only: on the server a request option sends the
                // call over HTTP, without the reader's session.
                this.alepha.isBrowser() ? sideRead : undefined,
              )
              .then((r) => r.items)
              .catch(() => undefined)
          : [];
        return () => {
          this.alepha.store.set(currentInstancesAtom, instances);
        };
      },
      leave: () => {
        this.alepha.store.set(currentInstancesAtom, undefined);
        this.alepha.store.set(currentErrorCountAtom, { count: 0 });
      },
    });
  }
}
