import { $atom, type Infer, z } from "alepha";

/**
 * Nodemailer connection pooling and rate limiting options
 */
export const nodemailerEmailOptions = $atom({
  name: "alepha.email.nodemailer.options",
  schema: z.object({
    pool: z.boolean().describe("Enable connection pooling").optional(),
    maxConnections: z
      .number()
      .describe("Maximum number of connections in pool")
      .optional(),
    maxMessages: z
      .number()
      .describe("Maximum messages per connection")
      .optional(),
    rateDelta: z
      .number()
      .describe("Time in milliseconds between message sends")
      .optional(),
    rateLimit: z
      .number()
      .describe("Maximum number of messages per rateDelta")
      .optional(),
  }),
  default: {},
  serverOnly: true,
});

export type NodemailerEmailProviderOptions = Infer<
  typeof nodemailerEmailOptions.schema
>;

declare module "alepha" {
  interface State {
    [nodemailerEmailOptions.key]: NodemailerEmailProviderOptions;
  }
}
