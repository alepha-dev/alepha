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
      "Synchronous work that held the event loop, in ms, measured by how late a timer fired. Attributed to the request in flight, or to the requests in flight as suspects; to none when the process spent almost no CPU time during the stall, which means it was not running. Node and Bun only, never under test. The default, 200, leaves room for a large page's server render, which holds the loop for its synchronous part (100 to 130 ms with React's development build).",
    ),
    "http.repeated-call": runtimeRuleSchema.describe(
      "Maximum outbound HttpClient calls to the same `<METHOD host/path-template>` from one call site within a single runtime unit (N+1 outbound HTTP detection).",
    ),
    "http.slow-upstream": runtimeRuleSchema.describe(
      "Maximum duration in ms of a single outbound HttpClient call, timed with performance.now().",
    ),
    "cf.subrequest-budget": runtimeRuleSchema
      .extend({
        cap: z
          .integer()
          .min(1)
          .describe(
            "Cloudflare Workers per-unit subrequest cap (50 on free tier, 10,000 by default on paid tier).",
          ),
      })
      .describe(
        "Percentage of the Cloudflare Workers subrequest cap consumed by one runtime unit (HttpClient + KV, R2, D1, Queue, AI, Email, and WAE SQL reads). Active on workerd only, never under test.",
      ),
    "process.heap-growth": runtimeRuleSchema
      .extend({
        windows: z
          .integer()
          .min(2)
          .describe(
            "Consecutive sampling windows whose minimum (trough) heapUsed must rise strictly monotonically before reporting growth.",
          ),
        windowMs: z
          .integer()
          .min(1)
          .describe("Duration of each memory sampling window in ms."),
        sampleIntervalMs: z
          .integer()
          .min(1)
          .describe(
            "How often process.memoryUsage() is sampled inside each window, in ms.",
          ),
        rssLimitMb: z
          .integer()
          .min(0)
          .describe(
            "Optional RSS ceiling in MB. When greater than 0, reports immediately if process RSS exceeds this ceiling.",
          ),
      })
      .describe(
        "Sustained heapUsed trough growth in MB across consecutive sampling windows (or RSS over rssLimitMb). Node and Bun only, off on serverless and under test.",
      ),
  }),
  default: {
    "request.slow-action": { enabled: true, limit: 1000, coldStartLimit: 5000 },
    "request.slow-page": { enabled: true, limit: 2000, coldStartLimit: 8000 },
    "response.too-large": { enabled: true, limit: 5_000_000 },
    "loop.blocked": { enabled: true, limit: 200, coldStartLimit: 1000 },
    "http.repeated-call": { enabled: true, limit: 10 },
    "http.slow-upstream": { enabled: true, limit: 3000, coldStartLimit: 5000 },
    "cf.subrequest-budget": { enabled: true, limit: 70, cap: 50 },
    "process.heap-growth": {
      enabled: true,
      limit: 64,
      windows: 5,
      windowMs: 5 * 60_000,
      sampleIntervalMs: 10_000,
      rssLimitMb: 0,
    },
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
    "http.repeated-call": true;
    "http.slow-upstream": true;
    "cf.subrequest-budget": true;
    "process.heap-growth": true;
  }
}
