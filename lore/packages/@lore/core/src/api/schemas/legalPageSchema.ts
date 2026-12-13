import { z } from "alepha";

/**
 * The three legal pages an instance may publish (#Q5022): `notice` answers
 * `/legal`, `privacy` answers `/privacy`, `terms` answers `/terms`.
 */
export const legalPageSchema = z.enum(["notice", "privacy", "terms"]);

export type LegalPageKey = z.Infer<typeof legalPageSchema>;
