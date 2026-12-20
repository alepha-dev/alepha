import { type Infer, z } from "alepha";

/**
 * What a job asks through Lore's own `ask` tool (#E245, #Q5764), in
 * Claude Code's `AskUserQuestion` shape: 1 to 4 questions, each with 2 to 4
 * options, one of them maybe recommended. A member may also type an answer
 * of their own ("Other").
 */
export const agentAskInputSchema = z.object({
  questions: z
    .array(
      z.object({
        question: z.text({ minLength: 1, maxLength: 1000 }),
        /**
         * A short label for the question, as `AskUserQuestion` has.
         */
        header: z.text({ maxLength: 60 }).optional(),
        options: z
          .array(
            z.object({
              label: z.text({ minLength: 1, maxLength: 200 }),
              description: z.text({ maxLength: 1000 }).optional(),
            }),
          )
          .min(2)
          .max(4),
        /**
         * The label of the option the agent recommends.
         */
        recommended: z.text({ maxLength: 200 }).optional(),
      }),
    )
    .min(1)
    .max(4),
});

export type AgentAskInput = Infer<typeof agentAskInputSchema>;
