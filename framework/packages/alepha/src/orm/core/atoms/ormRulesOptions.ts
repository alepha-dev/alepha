import { $atom, type Infer, runtimeRuleSchema, z } from "alepha";

/**
 * The database's runtime rules (see `RuntimeRulesProvider`): what one
 * statement, one request and one unit of work may cost before it is
 * reported as a violation. Every rule is on by default.
 */
export const ormRulesOptions = $atom({
  name: "alepha.orm.rules.options",
  schema: z.object({
    "db.slow-query": runtimeRuleSchema.describe(
      "One statement's duration, in ms, reported as `<op> <table>` with its call site, in a request or out of one.",
    ),
    "db.too-many-queries": runtimeRuleSchema.describe(
      "Statements one request runs, a streamed page's loaders included. Cache hits do not count. The default, 60, leaves room for a write that checks permissions, audits and emits events (40 to 60 statements in a real app), and flags the request that runs one statement per item it lists.",
    ),
    "db.repeated-query": runtimeRuleSchema.describe(
      "Statements of one shape (`<op> <table>`) from one call site in one unit of work (a request, a job run, a websocket message): a query in a loop, the N+1.",
    ),
    "db.unbounded-read": runtimeRuleSchema
      .extend({
        fullTable: z
          .boolean()
          .describe(
            "Also report a read whose where names no column at all and has no limit (`findMany({})`), whatever it returns today: the table is read whole. Judged during a request only: a job sweeping every project reads them all on purpose, and is held to the row limit. A `distinct` or `groupBy` read is not a full-table read.",
          ),
      })
      .describe("Rows one repository read returns. A raw query is not judged."),
  }),
  default: {
    "db.slow-query": { enabled: true, limit: 500, coldStartLimit: 2000 },
    "db.too-many-queries": { enabled: true, limit: 60, coldStartLimit: 120 },
    "db.repeated-query": { enabled: true, limit: 10 },
    "db.unbounded-read": { enabled: true, limit: 1000, fullTable: true },
  },
  serverOnly: true,
});

export type OrmRulesOptions = Infer<typeof ormRulesOptions.schema>;

declare module "alepha" {
  interface State {
    [ormRulesOptions.key]: OrmRulesOptions;
  }

  interface RuntimeRules {
    "db.slow-query": true;
    "db.too-many-queries": true;
    "db.repeated-query": true;
    "db.unbounded-read": true;
  }
}
