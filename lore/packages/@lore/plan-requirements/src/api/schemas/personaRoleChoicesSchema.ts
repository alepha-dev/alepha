import { type Infer, z } from "alepha";

/**
 * The roles a persona's app copy runs, realm by realm, as its sigil reported
 * them (#Q4594, #Q4598). `reported: false` when the copy has not said: the
 * persona form keeps a free-text role then, and nothing is flagged.
 */
export const personaRoleChoicesSchema = z.object({
  reported: z.boolean(),
  realms: z.array(
    z.object({
      realm: z.string(),
      roles: z.array(
        z.object({
          name: z.string(),
          description: z.string().optional(),
        }),
      ),
    }),
  ),
});

export type PersonaRoleChoices = Infer<typeof personaRoleChoicesSchema>;
