import { type Infer, z } from "alepha";

/**
 * One Agent host a run may pick, with the agent CLI the project's default
 * agent account runs there (#Q4504, #Q4636): its models are the run
 * dialog's.
 */
export const promptHostAgentSchema = z.object({
  host: z.text({ maxLength: 64 }),
  agent: z.text({ maxLength: 32 }),
});

export type PromptHostAgent = Infer<typeof promptHostAgentSchema>;
