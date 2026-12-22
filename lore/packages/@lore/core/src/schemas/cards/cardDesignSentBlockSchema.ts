import { type Infer, z } from "alepha";

import { cardDesignBlockSchema } from "./cardDesignBlockSchema.ts";

/**
 * A mockup as `card_show` takes it (#Q5989): the page is inline, and
 * `ChatCardService` stores it as a file. Its size is `CardFormat`'s rule, not
 * a `maxLength` here, so the refusal says what the cap is.
 */
export const cardDesignSentBlockSchema = cardDesignBlockSchema
  .omit({ file: true })
  .extend({
    html: z
      .string()
      .min(1)
      .describe(
        "The mockup's HTML and inline CSS, 200 KB at most. No script runs in it and nothing remote loads: images are data: URLs.",
      ),
  });

export type CardDesignSentBlock = Infer<typeof cardDesignSentBlockSchema>;
