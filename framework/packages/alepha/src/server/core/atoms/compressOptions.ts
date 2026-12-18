import { $atom, type Infer, z } from "alepha";

/**
 * Compression configuration atom.
 */
export const compressOptions = $atom({
  name: "alepha.server.compress.options",
  schema: z.object({
    disabled: z
      .boolean()
      .describe("Disable response compression entirely.")
      .optional(),
    allowedContentTypes: z
      .array(z.string())
      .describe("Content types eligible for compression."),
    threshold: z
      .integer()
      .describe(
        "Smallest buffered body, in bytes, worth compressing. A stream is always compressed: its size is unknown.",
      )
      .optional(),
  }),
  default: {
    threshold: 1024,
    allowedContentTypes: [
      "application/json",
      "text/html",
      "application/javascript",
      "text/plain",
      "text/css",
    ],
  },
  serverOnly: true,
});

export type CompressOptions = Infer<typeof compressOptions.schema>;

declare module "alepha" {
  interface State {
    [compressOptions.key]: CompressOptions;
  }
}
