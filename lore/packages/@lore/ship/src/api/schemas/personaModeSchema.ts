import { type Infer, z } from "alepha";

/**
 * Who may sign in as one of a copy's personas (#Q4596).
 *
 * - `off`: nobody. The app's persona route answers 404 and no key is sent.
 * - `agents`: Lore's tickets work (Open as, agents, the Playwright fixture);
 *   the login page shows no cards.
 * - `public`: tickets work, and the login page shows a card per persona that
 *   anyone reaching it can sign in with.
 */
export const personaModeSchema = z.enum(["off", "agents", "public"]);

export type PersonaMode = Infer<typeof personaModeSchema>;
