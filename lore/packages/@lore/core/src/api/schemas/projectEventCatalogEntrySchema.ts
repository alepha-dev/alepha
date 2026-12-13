import { type Infer, z } from "alepha";

/**
 * What a subscription's filter may name (#Q3892): one host, machine
 * (#Q4947), app, monitor, or prompt (#Q4997), each listed for the picker by
 * the package that owns it.
 */
export const PROJECT_EVENT_FILTER_RESOURCES = [
  "host",
  "machine",
  "app",
  "monitor",
  "prompt",
] as const;

export type ProjectEventFilterResource =
  (typeof PROJECT_EVENT_FILTER_RESOURCES)[number];

/**
 * One event a project can emit, as the Notifications page, `event_catalog`
 * and `lore event catalog` read it (#Q3892, #Q3895). `available` is false
 * when the project lacks the capability or option the event needs, and
 * `needs` says which.
 */
export const projectEventCatalogEntrySchema = z.object({
  name: z.string(),
  label: z.string(),
  resource: z.string(),
  fields: z.record(z.string(), z.string()),
  permission: z.string(),
  needs: z
    .object({
      capability: z.string(),
      option: z.string().optional(),
    })
    .optional(),
  filter: z
    .object({
      field: z.string(),
      resource: z.enum(PROJECT_EVENT_FILTER_RESOURCES),
    })
    .optional(),
  /**
   * Told only to the member it names, through their own subscription: a
   * mention (#Q4802). A channel or another member cannot subscribe to it.
   */
  personal: z.boolean().optional(),
  available: z.boolean(),
  reason: z.string().optional(),
});

export type ProjectEventCatalogEntry = Infer<
  typeof projectEventCatalogEntrySchema
>;
