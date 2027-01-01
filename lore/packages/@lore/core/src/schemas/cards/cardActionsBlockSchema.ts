import { type Infer, z } from "alepha";

/**
 * Buttons (#E249). A button never calls anything: clicking it posts its
 * `posts` text to the bot as the member's next message, and the bot acts on
 * it in its next turn, with its own tools and the member's rights.
 */
export const cardActionsBlockSchema = z.object({
  type: z.literal("actions"),
  buttons: z
    .array(
      z.object({
        label: z.text({ maxLength: 60 }),
        description: z.text({ maxLength: 140 }).optional(),
        posts: z
          .text({ maxLength: 500 })
          .describe(
            "What the member's message says when they click it. Needs no mention of you: the message is addressed to you already.",
          ),
      }),
    )
    .min(1)
    .max(6),
  recommended: z
    .text({ maxLength: 60 })
    .optional()
    .describe(
      "The `label` of the button you recommend, shown with a Recommended tag. Leave it out when you recommend none.",
    ),
});

export type CardActionsBlock = Infer<typeof cardActionsBlockSchema>;
