export interface StackTab {
  route:
    | "stackServices"
    | "stackDeploys"
    | "stackRevisions"
    | "stackVariables"
    | "stackSettings";
  labelKey:
    | "stacks.tab.services"
    | "stacks.tab.deploys"
    | "stacks.tab.revisions"
    | "stacks.tab.variables"
    | "stacks.tab.settings";
  fill?: boolean;
}

/**
 * The tabs of a stack environment's page (#Q4808), in their order, each a
 * child route of `projectStackEnvironment`: Settings last, as on an app.
 *
 * `fill` marks a tab whose table and panel own their scroll.
 */
export const STACK_TABS: StackTab[] = [
  { route: "stackServices", labelKey: "stacks.tab.services", fill: true },
  { route: "stackDeploys", labelKey: "stacks.tab.deploys" },
  { route: "stackRevisions", labelKey: "stacks.tab.revisions" },
  { route: "stackVariables", labelKey: "stacks.tab.variables" },
  { route: "stackSettings", labelKey: "stacks.tab.settings" },
];
