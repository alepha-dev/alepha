import { type Infer, z } from "alepha";

/**
 * What changed in a preference (#Q6381), applied in this order: `unset`
 * fields go, `set` fields take their new value, and `entries` changes a list
 * of named things (a DataTable's saved filters) one name at a time.
 *
 * A change and not the whole value, because a reader has the same table open
 * in several tabs and devices, each with its own copy of the value: a whole
 * one would undo everything saved elsewhere since that copy was read.
 */
export const userPreferenceChangeSchema = z.object({
  set: z.record(z.text(), z.any()).optional(),
  unset: z.array(z.text()).optional(),
  entries: z
    .record(
      z.text(),
      z.object({
        /**
         * Each replaces the entry under its `name`, or goes last.
         */
        set: z.array(z.record(z.text(), z.any())).optional(),
        /**
         * The names to drop.
         */
        remove: z.array(z.text()).optional(),
      }),
    )
    .optional(),
});

export type UserPreferenceChange = Infer<typeof userPreferenceChangeSchema>;
