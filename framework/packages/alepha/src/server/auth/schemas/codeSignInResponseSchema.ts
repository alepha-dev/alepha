import { type Infer, z } from "alepha";

/**
 * The answer of `/_auth/code` and `/_auth/code/resend`: the same whether or
 * not the address has an account, and whether or not a code actually left.
 */
export const codeSignInResponseSchema = z
  .object({
    sentTo: z.text().describe("The address the code went to, masked."),
    codeExpiration: z
      .integer()
      .describe("Seconds the code stays valid once it arrives."),
    cooldown: z
      .integer()
      .describe("Seconds before another code may be asked for."),
  })
  .meta({ title: "CodeSignInResponse" });

export type CodeSignInResponse = Infer<typeof codeSignInResponseSchema>;
