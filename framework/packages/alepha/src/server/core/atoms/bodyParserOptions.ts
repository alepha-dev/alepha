import { $atom, type Infer, z } from "alepha";

/**
 * Body parser configuration atom.
 */
export const bodyParserOptions = $atom({
  name: "alepha.server.body-parser.options",
  schema: z.object({
    inflate: z
      .boolean()
      .describe("Enable decompression of request body.")
      .default(true),
    limit: z
      .integer()
      .meta({ min: 0 })
      .describe("Maximum size of request body in bytes.")
      .default(100_000),
  }),
  default: {
    inflate: true,
    limit: 100_000,
  },
  serverOnly: true,
});

export type BodyParserOptions = Infer<typeof bodyParserOptions.schema>;

declare module "alepha" {
  interface State {
    [bodyParserOptions.key]: BodyParserOptions;
  }
}
