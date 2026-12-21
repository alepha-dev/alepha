import { z } from "alepha";

/**
 * The Protect the app dialog's form (#Q5171): a username, empty for the
 * project's slug, and a password, empty for one Lore generates. A typed one
 * is at least `SITE_GATE_MIN_PASSWORD_LENGTH` (10) characters: the dialog
 * holds its submit until it is.
 */
export const appProtectFormSchema = z.object({
  username: z.string().max(64).optional(),
  password: z.string().max(200).optional(),
});
