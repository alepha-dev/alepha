import { $atom, type Infer, z } from "alepha";

/**
 * Local file storage configuration atom
 */
export const localFileStorageOptions = $atom({
  name: "alepha.bucket.local.options",
  schema: z.object({
    storagePath: z
      .string()
      .describe(
        "Directory path where files will be stored. Empty: <DataDirectory.root>/buckets.",
      ),
  }),
  default: {
    storagePath: "",
  },
  serverOnly: true,
});

export type LocalFileStorageProviderOptions = Infer<
  typeof localFileStorageOptions.schema
>;

declare module "alepha" {
  interface State {
    [localFileStorageOptions.key]: LocalFileStorageProviderOptions;
  }
}
