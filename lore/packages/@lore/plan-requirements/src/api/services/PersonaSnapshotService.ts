import type { LorePersona } from "@alepha/lore/personas";

import type { Persona } from "../entities/personas.ts";
import { PersonaEmail } from "../schemas/PersonaEmail.ts";

/**
 * A persona as Lore hands it to an app (#E186): in a sign-in ticket, and in
 * the `LORE_PERSONAS` snapshot a local test or explore run starts its build
 * with (`LocalRunEnv`).
 *
 * Card and sign-in fields only: never who the persona is, its goals or its
 * frustrations, and never its picture. Lore writes no snapshot into a
 * deployed copy (#Q5259): a deployed copy signs personas in through tickets
 * alone, so there is no picker on its login page to feed.
 */
export class PersonaSnapshotService {
  /**
   * A persona as a ticket and a picker card need it.
   */
  public toLorePersona(row: Persona, projectSlug: string): LorePersona {
    return {
      id: String(row.id),
      number: row.number,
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
