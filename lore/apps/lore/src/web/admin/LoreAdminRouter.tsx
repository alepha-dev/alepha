import { $pageAdmin } from "@alepha/ui/admin";
import type {
  AdminAccountController,
  AdminGitHubController,
  AdminMcpController,
  AdminProjectController,
  AdminMachineController,
  AdminReportController,
} from "@lore/core/api";
import type { AdminModelPriceController } from "@lore/plan/api";
import { z } from "alepha";
import { $client } from "alepha/server/links";
import {
  CircleDollarSign,
  Flag,
  FolderKanban,
  GitPullRequest,
  Cpu,
  KeyRound,
  Plug,
} from "lucide-react";

/**
 * Lore's own pages inside the shared admin shell.
 *
 * `$pageAdmin` parents each one onto `AdminRouter`'s `/admin` layout and
 * registers the router, so this class is the whole integration — Lore adds a
 * page to a sidebar `@alepha/ui` owns without either side importing the
 * other's routes.
 *
 * `order: 100` and a group of Lore's own put these **above** the built-ins,
 * which are parked in a reserved high band — `Identity` (1000-1003) and
 * `System` (1010-1016); `useNavEntries` sorts groups by their smallest member,
 * so anything below 1000 leads.
 */
export class LoreAdminRouter {
  protected readonly projectApi = $client<AdminProjectController>();
  protected readonly machineApi = $client<AdminMachineController>();
  protected readonly accountApi = $client<AdminAccountController>();
  protected readonly mcpApi = $client<AdminMcpController>();
  protected readonly githubApi = $client<AdminGitHubController>();
  protected readonly reportApi = $client<AdminReportController>();
  protected readonly priceApi = $client<AdminModelPriceController>();
  /**
   * Gated on the action rather than on `admin:project:read` alone. The
   * permission is declared by this page's own `$secure`, so an admin holding
   * the `*` wildcard would be granted it whether or not the controller
   * behind it exists — the entry would sit in the sidebar over a dead API.
   */
  adminProjects = $pageAdmin({
    path: "/projects",
    head: { title: "Projects" },
    nav: {
      label: "Projects",
      icon: <FolderKanban />,
      group: "Lore",
      order: 100,
    },
    can: () => this.projectApi.findProjects.can(),
    lazy: () => import("./AdminProjects.tsx"),
  });

  /**
   * Every machine on the instance (#Q5091), the backstop for one whose
   * owner is gone. Read-only. Same gate as above: the action.
   */
  adminMachines = $pageAdmin({
    path: "/machines",
    head: { title: "Machines" },
    nav: {
      label: "Machines",
      icon: <Cpu />,
      group: "Lore",
      order: 102,
    },
    can: () => this.machineApi.findMachines.can(),
    lazy: () => import("./AdminMachines.tsx"),
  });

  /**
   * One machine (#Q5091), opened from the list. Hidden from the sidebar:
   * it carries a `nav` only so its crumb has a label.
   */
  adminMachine = $pageAdmin({
    path: "/machines/:machineId",
    head: { title: "Machine" },
    nav: { hidden: true, label: "Machine" },
    schema: { params: z.object({ machineId: z.uuid() }) },
    can: () => this.machineApi.getMachineAdmin.can(),
    lazy: () => import("./AdminMachine.tsx"),
  });

  /**
   * Every account on the instance (#Q4961): Cloudflare, Claude and Copilot
   * credentials, read-only and never a secret. Same gate as above.
   */
  adminAccounts = $pageAdmin({
    path: "/accounts",
    head: { title: "Accounts" },
    nav: {
      label: "Accounts",
      icon: <KeyRound />,
      group: "Lore",
      order: 103,
    },
    can: () => this.accountApi.findAccounts.can(),
    lazy: () => import("./AdminAccounts.tsx"),
  });

  /**
   * What the MCP surface is asked for, over time (#E65).
   *
   * Admin rather than a project page: a tool call is not scoped to a project
   * - `project_list` has none - and the audience is whoever maintains the
   * tool descriptions. Same gate shape as the two above: the action, so the
   * entry never sits over a dead API.
   */
  adminMcp = $pageAdmin({
    path: "/mcp",
    head: { title: "MCP" },
    nav: {
      label: "MCP",
      icon: <Plug />,
      group: "Lore",
      order: 104,
    },
    can: () => this.mcpApi.readMcpCalls.can(),
    lazy: () => import("./AdminMcp.client.tsx"),
  });

  /**
   * The instance's model price table (#Q5136, epic #E212): what a quest's
   * usage is priced at when its agent gave no dollars. Same gate shape.
   */
  adminModelPrices = $pageAdmin({
    path: "/model-prices",
    head: { title: "Model prices" },
    nav: {
      label: "Model prices",
      icon: <CircleDollarSign />,
      group: "Lore",
      order: 105,
    },
    can: () => this.priceApi.findModelPrices.can(),
    lazy: () => import("./AdminModelPrices.tsx"),
  });

  /**
   * The instance's GitHub App (#Q4360, epic #E177): created by GitHub's
   * manifest flow, or read from the environment. GitHub sends the admin back
   * here with the manifest's one-time code. Same gate shape as the others.
   */
  adminGitHub = $pageAdmin({
    path: "/github",
    head: { title: "GitHub" },
    nav: {
      label: "GitHub",
      icon: <GitPullRequest />,
      group: "Lore",
      order: 106,
    },
    can: () => this.githubApi.getGitHubApp.can(),
    lazy: () => import("./AdminGitHub.tsx"),
  });

  /**
   * What members reported (#Q6165): a copy of each, to remove the original or
   * dismiss the report. Same gate shape as the others.
   */
  adminReports = $pageAdmin({
    path: "/reports",
    head: { title: "Reports" },
    nav: {
      label: "Reports",
      icon: <Flag />,
      group: "Lore",
      order: 107,
    },
    can: () => this.reportApi.findReports.can(),
    lazy: () => import("./AdminReports.tsx"),
  });
}
