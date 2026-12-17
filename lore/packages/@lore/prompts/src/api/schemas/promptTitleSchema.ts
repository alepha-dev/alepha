import { promptArgSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * Lightweight summary of a project prompt returned by `listPromptTitles`
 * (#Q4817, #Q4964): everything the header jobs button, job panels/tables,
 * pinned prompt menus, spotlight group, and run dialog need without shipping
 * each prompt's full text (~100 KB).
 */
export const promptTitleSchema = z.object({
  name: z.text({ maxLength: 64 }),
  title: z.text({ maxLength: 120 }),
  args: z.array(promptArgSchema),
  pins: z.array(z.text({ maxLength: 32 })),
  pinStatuses: z
    .record(z.text({ maxLength: 32 }), z.array(z.text({ maxLength: 32 })))
    .optional(),
  permission: z.text({ maxLength: 64 }),
  host: z.text({ maxLength: 64 }).optional(),
  agent: z.text({ maxLength: 32 }).optional(),
  agentAccount: z.text({ maxLength: 64 }).optional(),
});

export type PromptTitle = Infer<typeof promptTitleSchema>;
