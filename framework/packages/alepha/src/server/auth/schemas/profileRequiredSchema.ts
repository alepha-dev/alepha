import { type Infer, z } from "alepha";

/**
 * What a sign-up by email code still needs once the code proved the
 * address: the fields the realm asks for before the account exists. Carried
 * by `ProfileRequiredError`, answered by `/_auth/code/verify`.
 */
export const profileRequiredSchema = z
  .object({
    email: z.text().describe("The address the code proved."),
    fields: z
      .object({
        username: z
          .enum(["required"])
          .optional()
          .describe("A username must be chosen."),
        firstNameLastName: z
          .enum(["required", "optional"])
          .optional()
          .describe("The first and last names, asked or only offered."),
      })
      .describe(
        "The fields to ask. When none is required, the step may be skipped.",
      ),
  })
  .meta({ title: "ProfileRequired" });

export type ProfileRequired = Infer<typeof profileRequiredSchema>;
