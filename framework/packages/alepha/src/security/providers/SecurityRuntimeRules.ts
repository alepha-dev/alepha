import { $hook, $inject, $store, Alepha, RuntimeRulesProvider } from "alepha";
// Type-only: loads the `orm:write:begin` hook declaration; `alepha/security`
// sits above `alepha/orm` in the submodule DAG.
import type {} from "alepha/orm";

import { securityRulesOptions } from "../atoms/securityRulesOptions.ts";
import { AUTHORIZED_CONTEXT_KEY } from "../helpers/authorizedContext.ts";

/**
 * Judges `security.open-write` (`alepha.security.rules.options`): flags any
 * mutating HTTP route (`POST`, `PUT`, `PATCH`, `DELETE`) executing a
 * repository write (including repository statements inside `atomicBatch` /
 * Cloudflare D1) without an active authorization overlay from `$secure`,
 * `$basicAuth`, or `withAuthorizedContext`.
 *
 * Lives in `alepha/security` (registered by `AlephaSecurity`) so applications
 * without security never emit open-write violations.
 */
export class SecurityRuntimeRules {
  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly options = $store(securityRulesOptions);

  protected readonly onWrite = $hook({
    on: "orm:write:begin",
    handler: ({ op, table }) => {
      if (this.alepha.isBrowser()) {
        return;
      }
      const unit = this.runtimeRules.currentUnit();
      if (!unit || unit.kind !== "request") {
        return;
      }
      const method = unit.method?.toUpperCase();
      if (
        method !== "POST" &&
        method !== "PUT" &&
        method !== "PATCH" &&
        method !== "DELETE"
      ) {
        return;
      }
      if (this.alepha.context.get<boolean>(AUTHORIZED_CONTEXT_KEY)) {
        return;
      }

      const key = `${op}:${table}`;
      let seen = unit.state.openWrites as Set<string> | undefined;
      if (!seen) {
        seen = new Set();
        unit.state.openWrites = seen;
      }
      if (seen.has(key)) {
        return;
      }
      seen.add(key);

      this.runtimeRules.judge({
        rule: "security.open-write",
        options: this.options["security.open-write"],
        measured: 1,
        unit: "writes",
        runtimeUnit: unit,
        ignoreColdStart: true,
        context: {
          op,
          ...(table ? { table } : {}),
        },
      });
    },
  });
}
