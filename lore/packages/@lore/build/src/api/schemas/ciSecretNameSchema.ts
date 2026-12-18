import { type Infer, z } from "alepha";

/**
 * Valid POSIX environment variable name for a project CI secret (#E231, #Q5506).
 */
export const ciSecretNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

export type CiSecretName = Infer<typeof ciSecretNameSchema>;
