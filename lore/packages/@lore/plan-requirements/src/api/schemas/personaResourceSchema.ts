import { type Infer, z } from "alepha";

import { personas } from "../entities/personas.ts";

/**
 * A persona as every surface reads it (#E153): the row without its
 * soft-delete stamp.
 */
export const personaResourceSchema = personas.schema
  .omit({ deletedAt: true })
  .extend({
    /**
     * Why the persona's role does not match what its copy reports
     * (#Q4598): `role` for a role it does not run (an old free-text value
     * included), `realm` for a realm it does not declare. Absent when it
     * matches, or when the copy has not reported its roles.
     */
    roleProblem: z.enum(["role", "realm"]).optional(),
    /**
     * The e-mail the persona signs in with: its `demoAccount` when that is
     * an e-mail, else `persona-<number>.<project slug>@personas.invalid`.
     */
    signInEmail: z.string().optional(),
    /**
     * Why the redeploy its copy owes is blocked (#Q4603): a snapshot over
     * its cap, a persona whose role the copy does not run. Absent otherwise.
     */
    redeployBlocked: z.string().optional(),
  });

export type PersonaResource = Infer<typeof personaResourceSchema>;
