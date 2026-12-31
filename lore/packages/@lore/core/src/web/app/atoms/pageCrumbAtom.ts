import { $atom, z } from "alepha";

/**
 * The leaf a project page names for itself once its own read has answered
 * (#Q3408): a monitor's name, a deploy's status, a drill-down's dimension.
 *
 * Written by `usePageCrumb`, read by `ProjectTrail`, which appends it when
 * `routeName` is the page open. Keyed by route rather than cleared on time,
 * so a leaf left by the page before never reaches the next one's trail. A
 * page whose leaf its loader already knows hands it up through its own atom
 * and a crumb contribution instead, as the host and the area do.
 */
export const pageCrumbAtom = $atom({
  name: "lor.page.crumb",
  schema: z
    .object({
      routeName: z.string(),
      label: z.string(),
      /**
       * What the document title says in place of `label`, when the breadcrumb
       * shortens it: a bot session's id there, its name in the tab (#Q6710).
       */
      title: z.string().optional(),
      /**
       * The page's own bar shows it: a phone's header, which has room for one
       * step, keeps the section instead (#Q6112).
       */
      onPage: z.boolean().optional(),
    })
    .optional(),
});
