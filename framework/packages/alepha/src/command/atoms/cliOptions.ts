import { $atom, type Infer, z } from "alepha";

/**
 * CLI provider configuration atom
 */
export const cliOptions = $atom({
  name: "alepha.command.cli.options",
  schema: z.object({
    name: z.string().describe("Name of the CLI application.").optional(),
    description: z
      .string()
      .describe("Description of the CLI application.")
      .optional(),
    argv: z
      .array(z.string())
      .describe("Command line arguments to parse.")
      .optional(),
  }),
  default: {},
  serverOnly: true,
});

export type CliProviderOptions = Infer<typeof cliOptions.schema>;

declare module "alepha" {
  interface State {
    [cliOptions.key]: CliProviderOptions;
  }
}
