/**
 * The address of a stack environment's tab, its Services by default.
 */
export const stackPath = (
  projectSlug: string,
  stack: string,
  env: string,
  tab = "services",
): `/${string}` => `/${projectSlug}/stacks/${stack}/${env}/${tab}`;
