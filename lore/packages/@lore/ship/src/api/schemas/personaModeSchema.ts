import { type Infer, z } from "alepha";

/**
 * Who may sign in as one of a copy's personas (#Q4596).
 *
 * - `off`: nobody. The app's persona route answers 404 and no key is sent.
 * - `agents`: Lore's tickets work (Open as, agents, the Playwright fixture);
 *   the login page shows no cards.
 *
 * There is no public mode (#Q5259): a deployed copy never lets a visitor of
 * its login page pick a persona. A stored `public` was migrated to `agents`.
 */
export const personaModeSchema = z.enum(["off", "agents"]);

export type PersonaMode = Infer<typeof personaModeSchema>;
