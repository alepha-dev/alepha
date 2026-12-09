import { type Infer, z } from "alepha";

/**
 * One capability as `lore project capability list` reads it (#Q3141): every
 * key the registry declares, whether this project has it on, and each of its
 * options with its current value. Read from `CapabilityRegistry` on the
 * server, so no client keeps a hand-written list of keys.
 *
 * `preselected` is what a first enable starts the option at, as the Settings
 * switch does: `lore project capability enable` on an off capability starts
 * from it (#Q4728). Optional, so a client reading an older server falls back
 * to every option off.
 */
export const projectCapabilityStateSchema = z.object({
  key: z.text(),
  name: z.text(),
  enabled: z.boolean(),
  options: z.array(
    z.object({
      key: z.text(),
      enabled: z.boolean(),
      preselected: z.boolean().optional(),
    }),
  ),
});

export type ProjectCapabilityState = Infer<typeof projectCapabilityStateSchema>;
