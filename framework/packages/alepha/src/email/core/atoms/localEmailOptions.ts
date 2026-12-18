import { $atom, type Infer, z } from "alepha";

/**
 * Local email provider configuration atom
 */
export const localEmailOptions = $atom({
  name: "alepha.email.local.options",
  schema: z.object({
    directory: z
      .string()
      .describe(
        "Directory path where email files will be stored. Empty: <DataDirectory.root>/emails.",
      ),
  }),
  default: {
    directory: "",
  },
  serverOnly: true,
});

export type LocalEmailProviderOptions = Infer<typeof localEmailOptions.schema>;

declare module "alepha" {
  interface State {
    [localEmailOptions.key]: LocalEmailProviderOptions;
  }
}
