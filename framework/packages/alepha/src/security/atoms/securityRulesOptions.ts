import { $atom, type Infer, runtimeRuleSchema, z } from "alepha";

/**
 * Security runtime rules (`alepha.security.rules.options`): flags mutating
 * HTTP routes (`POST`, `PUT`, `PATCH`, `DELETE`) executing repository writes
 * without an authorization middleware (`$secure`, `$basicAuth`, or a custom
 * guard using `withAuthorizedContext`).
 */
export const securityRulesOptions = $atom({
  name: "alepha.security.rules.options",
  schema: z.object({
    "security.open-write": runtimeRuleSchema.describe(
      "Flags a mutating HTTP route (POST, PUT, PATCH, DELETE) that executes a repository write without an authorization middleware (`$secure`, `$basicAuth`, or `withAuthorizedContext`).",
    ),
  }),
  default: {
    "security.open-write": { enabled: true, limit: 0 },
  },
  serverOnly: true,
});

export type SecurityRulesOptions = Infer<typeof securityRulesOptions.schema>;

declare module "alepha" {
  interface State {
    [securityRulesOptions.key]: SecurityRulesOptions;
  }

  interface RuntimeRules {
    "security.open-write": true;
  }
}
