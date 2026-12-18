import { type Infer, z } from "alepha";

export const httpServerEnvSchema = z.object({
  SERVER_PORT: z
    .integer()
    // `PORT` is what a host that allocates the port for you injects (Heroku,
    // Cloud Run, Railway, Fly), and it is read only when SERVER_PORT is unset.
    .meta({ min: 0, max: 65535, aliases: ["PORT"], secret: false })
    .describe("Set 0 to listen on a random port.")
    .default(3000),
  SERVER_HOST: z.text({
    default: "localhost",
    secret: false,
    description: "Set 0.0.0.0 to listen on all interfaces.",
  }),
  SERVER_UNIX: z
    .text({
      secret: false,
      description:
        "Unix domain socket path to listen on instead of TCP host/port.",
    })
    .optional(),
  SERVER_UNIX_MODE: z
    .text({
      secret: false,
      description:
        "Octal file permission mode for the Unix domain socket (default 0600).",
    })
    .optional(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof httpServerEnvSchema>> {}
}
