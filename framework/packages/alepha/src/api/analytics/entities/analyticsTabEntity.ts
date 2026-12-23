import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * A question someone saved on the analytics page: a metric of a dataset,
 * split by one of its dimensions, filtered on others. Every name in it is a
 * key of the dataset's view.
 *
 * The keys are not checked again once stored: a dataset is code, and may lose
 * a metric a tab still names. The page says so and offers to delete the tab.
 */
export const analyticsTabEntity = $entity({
  name: "analytics_tabs",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    name: z.text({ maxLength: 60 }),
    dataset: z.text({ maxLength: 255 }),
    metric: z.text({ maxLength: 255 }),
    dimension: z.text({ maxLength: 255 }),
    /**
     * The value kept per dimension.
     */
    filters: db.default(
      z.record(
        z.text({ maxLength: 255 }),
        z.union([z.string().max(2048), z.number()]),
      ),
      {},
    ),
    /**
     * Who saved it. No foreign key: an app may keep its users elsewhere.
     */
    createdBy: z.text({ maxLength: 255 }).optional(),
  }),
});

export type AnalyticsTabEntity = Infer<typeof analyticsTabEntity.schema>;
