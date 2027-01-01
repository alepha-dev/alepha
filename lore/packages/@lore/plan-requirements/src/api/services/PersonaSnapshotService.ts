import type { TestAccount } from "alepha/api/users";

import type { Persona } from "../entities/personas.ts";
import { PersonaEmail } from "../schemas/PersonaEmail.ts";

/**
 * A persona as the framework's test account (#E186, #Q6876): what a sign-in
 * link carries, and an entry of the `TEST_ACCOUNTS` a local test or explore
 * run starts its build with (`LocalRunEnv`).
 *
 * Sign-in fields only: never who the persona is, its goals, its frustrations
 * or its picture. Lore writes no list into a deployed copy (#Q5259): a
 * deployed copy signs personas in through links alone.
 */
export class PersonaSnapshotService {
  public toTestAccount(row: Persona, projectSlug: string): TestAccount {
    return {
      id: String(row.id),
      name: row.name,
      ...(row.role ? { title: row.role } : {}),
      email: PersonaEmail.of(row, projectSlug),
      ...(row.realm ? { realm: row.realm } : {}),
      ...(row.alephaRole ? { role: row.alephaRole } : {}),
      ...(row.attributes && Object.keys(row.attributes).length
        ? { attributes: row.attributes }
        : {}),
    };
  }
}
