/**
 * The tabs of a stack environment's page (#Q4808), in their order, each a
 * child route of `projectStackEnvironment`: Settings last, as on an app.
 */
export const STACK_TABS = [
  { route: "stackServices", labelKey: "stacks.tab.services" },
  { route: "stackDeploys", labelKey: "stacks.tab.deploys" },
  { route: "stackRevisions", labelKey: "stacks.tab.revisions" },
  { route: "stackRoutes", labelKey: "stacks.tab.routes" },
  { route: "stackVariables", labelKey: "stacks.tab.variables" },
  { route: "stackVolumes", labelKey: "stacks.tab.volumes" },
  { route: "stackBackups", labelKey: "stacks.tab.backups" },
  { route: "stackSettings", labelKey: "stacks.tab.settings" },
] as const;
