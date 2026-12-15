import { $inject, Alepha, z } from "alepha";
import { $page, NotFound, Redirection } from "alepha/react/router";
import { isHttpError } from "alepha/server";
import { createElement } from "react";

import { $pageProject, $pageProjectSettings } from "./$pageProject.ts";
import ProjectPageSkeleton from "./components/project/ProjectPageSkeleton.tsx";
import RedirectPage from "./components/shared/RedirectPage.tsx";

/**
 * The machines' pages (#E205): the machine console with its tabs, and
 * Settings > Hosts, its Machines and Accounts tabs. The Go Bay's host
 * console went with the hosts (#Q4968).
 */
export class HostRouter {
  alepha = $inject(Alepha);
  /**
   * The console for one machine, the TypeScript Bay (#Q5091), under the
   * project at `/:projectSlug/machines/:machineSlug`: Overview, Apps,
   * Metrics, Runners, Commands and Settings (which holds the ingress), on the Machine API
   * (`ProjectMachineController`). A lent machine opens too, read-only: what
   * a member may change is the API's answer (`can`), the home project's.
   *
   * ⚠️ `:machineSlug`, never `:slug`: one param name per tree position.
   */
  machine = $pageProject({
    loading: ProjectPageSkeleton,
    name: "machine",
    path: "/machines/:machineSlug",
    schema: { params: z.object({ machineSlug: z.string() }) },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Machine`,
    }),
    lazy: () => import("./components/machine/MachineLayout.tsx"),
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return createElement(NotFound, { style: { height: "100%" } });
      }
    },
  });

  machineOverview = $page({
    parent: this.machine,
    name: "machineOverview",
    nav: { hidden: true, label: "Overview" },
    path: "/",
    lazy: () => import("./components/machine/MachineOverview.tsx"),
  });

  machineApps = $page({
    parent: this.machine,
    name: "machineApps",
    nav: { hidden: true, label: "Apps" },
    path: "/apps",
    lazy: () => import("./components/machine/MachineApps.tsx"),
  });

  /**
   * The Ingress tab moved into Settings (#Q5213): the route stays for the
   * links people hold, and lands on the Settings tab.
   */
  machineIngress = $page({
    parent: this.machine,
    name: "machineIngress",
    nav: { hidden: true, label: "Ingress" },
    path: "/ingress",
    component: RedirectPage,
    // Annotated `Promise<void>` because it always throws.
    loader: async ({ url }): Promise<void> => {
      throw new Redirection({
        redirect: url.pathname.replace(/\/ingress\/?$/, "/settings"),
      });
    },
  });

  /**
   * CPU, memory, disk and load from the frames the machine sent, over the
   * range in `?range=`.
   */
  machineMetrics = $page({
    parent: this.machine,
    name: "machineMetrics",
    nav: { hidden: true, label: "Metrics" },
    path: "/metrics",
    lazy: () => import("./components/machine/MachineMetrics.tsx"),
  });

  machineRunners = $page({
    parent: this.machine,
    name: "machineRunners",
    nav: { hidden: true, label: "Runners" },
    path: "/runners",
    lazy: () => import("./components/machine/MachineRunners.tsx"),
  });

  machineCommands = $page({
    parent: this.machine,
    name: "machineCommands",
    nav: { hidden: true, label: "Commands" },
    path: "/commands",
    lazy: () => import("./components/machine/MachineCommands.tsx"),
  });

  machineSettings = $page({
    parent: this.machine,
    name: "machineSettings",
    nav: { hidden: true, label: "Settings" },
    path: "/settings",
    lazy: () => import("./components/machine/MachineSettings.tsx"),
  });

  /**
   * Settings > Hosts > Machines (#Q4951, epic #E205): the machines running
   * Bay.
   */
  projectSettingsMachines = $pageProjectSettings({
    name: "projectSettingsMachines",
    path: "/machines",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Machines`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsMachinesPage.tsx"),
  });

  /**
   * Settings > Hosts > Accounts (#Q4961, epic #E206): every credential the
   * project deploys, routes and runs agents with, beside the machines its
   * jobs run on.
   */
  projectSettingsAccounts = $pageProjectSettings({
    name: "projectSettingsAccounts",
    path: "/accounts",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Accounts`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsAccountsPage.tsx"),
  });
}
