import { $atom, type Infer, runtimeRuleSchema, z } from "alepha";

/**
 * The server's runtime rules (see `RuntimeRulesProvider`): how long a
 * request's handler or a page's render may take, and how large a response
 * may be, before it is reported as a violation. Every rule is on by default.
 */
export const serverRulesOptions = $atom({
  name: "alepha.server.rules.options",
  schema: z.object({
    "request.slow-action": runtimeRuleSchema.describe(
      "An `$action`'s (or a plain route's) duration in ms, timed from its handler: after the body is parsed, so a slow upload is not a slow handler.",
    ),
    "request.slow-page": runtimeRuleSchema.describe(
      "A `$page`'s time in ms until its loaders resolved and the React shell is ready. The rest of a streamed page is not timed.",
    ),
    "response.too-large": runtimeRuleSchema.describe(
      "A response body's size in bytes, before compression. File replies (`z.file()`) and static files are not judged.",
    ),
    "loop.blocked": runtimeRuleSchema.describe(
      "Synchronous work that held the event loop, in ms, measured by how late a timer fired. Attributed to the request in flight, or to the requests in flight as suspects. Node and Bun only, never under test. The default, 200, leaves room for a large page's server render, which holds the loop for its synchronous part (100 to 130 ms with React's development build).",
    ),
  }),
  default: {
    "request.slow-action": { enabled: true, limit: 1000, coldStartLimit: 5000 },
    "request.slow-page": { enabled: true, limit: 2000, coldStartLimit: 8000 },
    "response.too-large": { enabled: true, limit: 5_000_000 },
    "loop.blocked": { enabled: true, limit: 200, coldStartLimit: 1000 },
  },
  serverOnly: true,
});

export type ServerRulesOptions = Infer<typeof serverRulesOptions.schema>;

declare module "alepha" {
  interface State {
    [serverRulesOptions.key]: ServerRulesOptions;
  }

  interface RuntimeRules {
    "request.slow-action": true;
    "request.slow-page": true;
    "response.too-large": true;
    "loop.blocked": true;
  }
}
