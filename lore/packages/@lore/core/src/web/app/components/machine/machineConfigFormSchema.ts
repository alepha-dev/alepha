import { z } from "alepha";

/**
 * The Settings tab's configuration field (#Q5091): the configuration Lore
 * holds for the machine, as JSON text, parsed on save.
 */
export const machineConfigFormSchema = z.object({
  config: z.text({ maxLength: 65_536 }),
});
