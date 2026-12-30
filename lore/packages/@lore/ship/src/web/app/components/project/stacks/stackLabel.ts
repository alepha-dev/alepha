/**
 * What the pages call one environment of a stack: `crm-production`, the name
 * of the thing that runs, rather than a stack and an environment to put
 * together (#Q6638). A stack with no environment yet has its bare name.
 *
 * The CLI, the MCP tools and Bay keep addressing it as `<stack>/<env>`.
 */
export const stackLabel = (stack: string, env?: string): string =>
  env ? `${stack}-${env}` : stack;
