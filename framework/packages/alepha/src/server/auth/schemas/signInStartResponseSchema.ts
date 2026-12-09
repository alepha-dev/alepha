import { type Infer, z } from "alepha";

/**
 * The answer of `/_auth/start`, the first step of the email-first sign-in
 * page: what comes next for the identifier typed, and, when the code comes
 * next, the fields of a `/_auth/code` answer, since the same call sent it.
 */
export const signInStartResponseSchema = z
  .object({
    next: z
      .enum(["password", "code", "unknown"])
      .describe(
        "What comes next: the password form, the code boxes (the code was sent), or unknown for a username or phone number naming no account.",
      ),
    others: z
      .array(z.enum(["password", "code", "passkey"]))
      .describe("The methods the person may switch to from the next step."),
    sentTo: z
      .text()
      .optional()
      .describe("The address the code went to, masked, when next is code."),
    codeExpiration: z
      .integer()
      .optional()
      .describe("Seconds the code stays valid, when next is code."),
    cooldown: z
      .integer()
      .optional()
      .describe("Seconds before another code may be asked for."),
  })
  .meta({ title: "SignInStartResponse" });

export type SignInStartResponse = Infer<typeof signInStartResponseSchema>;
