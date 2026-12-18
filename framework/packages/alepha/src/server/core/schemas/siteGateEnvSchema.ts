import { type Infer, z } from "alepha";

export const siteGateEnvSchema = z.object({
  SITE_GATE_USERNAME: z
    .text({
      description:
        "Username of the site gate: with SITE_GATE_PASSWORD, puts the whole site behind HTTP basic auth.",
    })
    .optional(),
  SITE_GATE_PASSWORD: z
    .text({
      description:
        "Password of the site gate: with SITE_GATE_USERNAME, puts the whole site behind HTTP basic auth.",
    })
    .optional(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof siteGateEnvSchema>> {}
}
