import { type Infer, z } from "alepha";

/**
 * Trust-source filter for the Errors inbox (#Q5585): `trusted` keeps groups
 * trusted by a member (or server groups trusted on arrival), `untrusted` keeps
 * groups still awaiting trust.
 */
export const projectErrorTrustedSchema = z
  .enum(["trusted", "untrusted"])
  .meta({ mode: "text" });

export type ProjectErrorTrusted = Infer<typeof projectErrorTrustedSchema>;
