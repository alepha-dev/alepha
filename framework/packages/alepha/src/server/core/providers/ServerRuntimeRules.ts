import { $hook, $inject, $store, RuntimeRulesProvider } from "alepha";

import { serverRulesOptions } from "../atoms/serverRulesOptions.ts";

/**
 * The server's runtime rules (`alepha.server.rules.options`), judged once a
 * response is over (`server:response:end`):
 *
 * - `request.slow-action`: the handler's duration, from the moment it was
 *   called (after the body was parsed), for every route but a page or an
 *   `$sse` stream. Its context says what the database took of it.
 * - `request.slow-page`: a page's time until its loaders resolved and the
 *   React shell was ready, which the page renderer records on the unit
 *   (`state.pageReadyMs`). Not the first byte: the early head leaves before
 *   the loaders run.
 * - `response.too-large`: the body's size before compression, a stream
 *   counted as it was read. File replies are not judged.
 *
 * The timings are the router's (`state.handlerMs`), on `performance.now()`.
 */
export class ServerRuntimeRules {
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly options = $store(serverRulesOptions);

  protected readonly onResponseEnd = $hook({
    on: "server:response:end",
    handler: ({ unit, bytes, file, metrics }) => {
      // `POST /api/_batch` judges `request.slow-action` and `response.too-large`
      // per local entry (plus an aggregate response-size check with top action
      // attribution) inside `ServerLinksProvider.batch` (#Q5484).
      if (unit.state.batch === true) {
        return;
      }

      const options = this.options;
      if (unit.state.page === true) {
        const pageReadyMs = unit.state.pageReadyMs;
        if (typeof pageReadyMs === "number") {
          this.runtimeRules.judge({
            rule: "request.slow-page",
            options: options["request.slow-page"],
            measured: pageReadyMs,
            unit: "ms",
            runtimeUnit: unit,
            context: this.dbContext(metrics.db),
          });
        }
      } else if (unit.state.sse !== true) {
        const handlerMs = unit.state.handlerMs;
        if (typeof handlerMs === "number") {
          this.runtimeRules.judge({
            rule: "request.slow-action",
            options: options["request.slow-action"],
            measured: handlerMs,
            unit: "ms",
            runtimeUnit: unit,
            context: this.dbContext(metrics.db),
          });
        }
      }

      if (!file && bytes !== undefined) {
        this.runtimeRules.judge({
          rule: "response.too-large",
          options: options["response.too-large"],
          measured: bytes,
          unit: "bytes",
          runtimeUnit: unit,
        });
      }
    },
  });

  /**
   * What the database took of the request, for the context.
   */
  protected dbContext(db?: {
    count: number;
    durationMs: number;
  }): Record<string, number> {
    return db
      ? { dbQueries: db.count, dbMs: Math.round(db.durationMs) }
      : { dbQueries: 0, dbMs: 0 };
  }
}
