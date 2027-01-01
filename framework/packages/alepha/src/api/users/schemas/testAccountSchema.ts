import { type Infer, z } from "alepha";

/**
 * An account of `TEST_ACCOUNTS`, or the one a signed link carries: what a
 * sign-in needs, and what the sign-in page's picker shows.
 */
export const testAccountSchema = z.object({
  /**
   * What finds the account again: a second sign-in with the same id is the
   * same account, whatever else changed.
   */
  id: z.string().min(1).max(64),
  /**
   * Defaults to the id.
   */
  name: z.string().min(1).max(80).optional(),
  /**
   * One line under the name in the picker: "Shop manager".
   */
  title: z.string().max(120).optional(),
  /**
   * Defaults to an address no mail ever leaves for, made from the id.
   */
  email: z.string().min(3).max(200).optional(),
  /**
   * The realm it signs into. Absent: the app's default realm.
   */
  realm: z.string().max(64).optional(),
  /**
   * Its one role. Absent: the realm's default roles.
   */
  role: z.string().max(120).optional(),
  /**
   * Handed to the app's `testAccount:signIn:before` hook.
   */
  attributes: z.record(z.string().max(64), z.string().max(256)).optional(),
});

export type TestAccount = Infer<typeof testAccountSchema>;

/**
 * What the sign-in page knows of an account: what its picker shows and posts,
 * never the e-mail nor the attributes.
 */
export const testAccountChoiceSchema = testAccountSchema
  .pick({ id: true, title: true })
  .extend({ name: z.string() });

export type TestAccountChoice = Infer<typeof testAccountChoiceSchema>;
