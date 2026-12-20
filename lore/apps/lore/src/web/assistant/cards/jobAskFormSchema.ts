import { z } from "alepha";

/**
 * The Ask card's answers, per question (at most 4, #Q5764): the option
 * chosen (`choiceN`) and the "Other" field (`otherN`, one line).
 */
export const jobAskFormSchema = z.object({
  choice0: z.text({ maxLength: 200 }).optional(),
  choice1: z.text({ maxLength: 200 }).optional(),
  choice2: z.text({ maxLength: 200 }).optional(),
  choice3: z.text({ maxLength: 200 }).optional(),
  other0: z.text({ maxLength: 256 }).optional(),
  other1: z.text({ maxLength: 256 }).optional(),
  other2: z.text({ maxLength: 256 }).optional(),
  other3: z.text({ maxLength: 256 }).optional(),
});
