import { type Infer, z } from "alepha";

/**
 * A choice among options (#E249), one or, with `multiple`, several. The
 * chosen labels are posted to the bot as the member's next message.
 */
export const cardChoiceBlockSchema = z.object({
  type: z.literal("choice"),
  label: z.text({ maxLength: 200 }),
  options: z
    .array(
      z.object({
        label: z.text({ maxLength: 80 }),
        description: z.text({ maxLength: 140 }).optional(),
      }),
    )
    .min(2)
    .max(10),
  recommended: z
    .text({ maxLength: 80 })
    .optional()
    .describe(
      "The `label` of the option you recommend, shown with a Recommended tag. Leave it out when you recommend none.",
    ),
  multiple: z.boolean().optional(),
  submit: z.text({ maxLength: 40 }).optional(),
});

export type CardChoiceBlock = Infer<typeof cardChoiceBlockSchema>;
