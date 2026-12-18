import { $atom, type Infer, z } from "alepha";

/**
 * How a JSON response is checked against its schema.
 */
export const serverResponseOptions = $atom({
  name: "alepha.server.response.options",
  schema: z.object({
    checks: z
      .enum(["always", "development"])
      .describe(
        "When a JSON response runs its schema's constraint checks (lengths, ranges, patterns, formats). `development`: outside production only; in production the response is still shaped by its schema and type-checked. `always`: in production too.",
      ),
  }),
  default: {
    checks: "development",
  },
  serverOnly: true,
});

export type ServerResponseOptions = Infer<typeof serverResponseOptions.schema>;

declare module "alepha" {
  interface State {
    [serverResponseOptions.key]: ServerResponseOptions;
  }
}
