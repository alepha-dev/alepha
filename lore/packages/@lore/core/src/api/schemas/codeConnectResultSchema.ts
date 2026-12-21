import { type Infer, z } from "alepha";

import { projectGitHubConnectionSchema } from "./projectGitHubConnectionSchema.ts";

/**
 * A connect through a code account (#Q4971): the connection, and Lore's
 * webhook on the repository. When Lore could not write it (a token that may
 * not manage hooks), `secret` is the one chance to add it by hand: Lore
 * keeps only its hash.
 */
export const codeConnectResultSchema = z.object({
  connection: projectGitHubConnectionSchema,
  /**
   * The project was already connected to its Lore repository, which Build
   * connects on its own: the connect changed nothing.
   */
  alreadyConnected: z.boolean().optional(),
  /**
   * Lore's webhook on the repository: GitLab's, written per connection.
   * Absent on GitHub, whose App carries one webhook for every repository.
   */
  webhook: z
    .object({
      url: z.string(),
      installed: z.boolean(),
      secret: z.string().optional(),
    })
    .optional(),
});

export type CodeConnectResult = Infer<typeof codeConnectResultSchema>;
