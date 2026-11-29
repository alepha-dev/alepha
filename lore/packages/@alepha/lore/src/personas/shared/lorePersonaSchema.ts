import { type Infer, z } from "alepha";

/**
 * A persona as Lore hands it to an app (#E186): in a sign-in ticket, and in
 * the `LORE_PERSONAS` snapshot a public demo copy shows as login cards.
 *
 * What a card shows and what a sign-in needs, nothing more: never who the
 * persona is, its goals or its frustrations, and never image bytes. The app
 * never calls Lore for it.
 */
export const lorePersonaSchema = z.object({
  /**
   * Lore's id of the persona: with the realm, what finds the app's account
   * for it (`identities.providerUserId = "<realm>:<id>"`).
   */
  id: z.string().min(1).max(64),
  /**
   * Its per-project number in Lore (`#A3`), for a card's colour.
   */
  number: z.integer().min(1),
  name: z.string().min(1).max(80),
  /**
   * One line, a card's subtitle: "Shop manager".
   */
  title: z.string().max(120).optional(),
  /**
   * The e-mail its account carries: the persona's demo account, or
   * `persona-<n>.<project>@personas.invalid`.
   */
  email: z.string().min(3).max(200),
  /**
   * The realm it signs into. Absent: the app's default realm.
   */
  realm: z.string().max(64).optional(),
  /**
   * Its one Alepha role, which its account is given.
   */
  role: z.string().max(120).optional(),
  /**
   * Handed to the app's `lore:persona:signIn:before` hook.
   */
  attributes: z.record(z.string().max(64), z.string().max(256)).optional(),
  /**
   * A public, content-hashed URL of its picture, for a card.
   */
  avatar: z.string().max(500).optional(),
});

export type LorePersona = Infer<typeof lorePersonaSchema>;
