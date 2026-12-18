import { type Infer, z } from "alepha";

export const cliEnvSchema = z.object({
  CLI_NAME: z.text({
    default: "cli",
    secret: false,
    description: "Name of the CLI application.",
  }),
  CLI_DESCRIPTION: z.text({
    default: "",
    secret: false,
    description: "Description of the CLI application.",
  }),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof cliEnvSchema>> {}
}
