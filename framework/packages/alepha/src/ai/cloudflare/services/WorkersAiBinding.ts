import { $env } from "alepha";

import { workersAiEnvSchema } from "../schemas/workersAiEnvSchema.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * The Workers AI binding an app declares by registering `AlephaAiCloudflare`.
 *
 * Registered on every runtime, unlike `WorkersAiProvider`: the Cloudflare
 * build runs on Node and finds it by `id` to emit the `ai` binding, while
 * the provider itself (and `alepha/ai`, whose default it would otherwise
 * fix) is only registered on Workers. It imports nothing from `alepha/ai` on
 * purpose, so registering it off Workers leaves the provider choice to the
 * vendor modules registered after it.
 */
export class WorkersAiBinding {
  public static readonly id: string = "alepha.ai.WorkersAiBinding";

  protected readonly env = $env(workersAiEnvSchema);

  /**
   * The binding name, `AI` unless `AI_BINDING` says otherwise.
   */
  public get bindingName(): string {
    return this.env.AI_BINDING;
  }

  /**
   * The AI Gateway the binding routes through, when `AI_GATEWAY_ID` is set.
   */
  public get gatewayId(): string | undefined {
    return this.env.AI_GATEWAY_ID || undefined;
  }
}
