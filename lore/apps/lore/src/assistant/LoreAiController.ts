import { McpProjectScope } from "@lore/core/api";
import { $inject, type ProvidingMiddleware } from "alepha";
import { AiController, type AiEndpoint } from "alepha/api/ai";
import { $secure, type SecureMiddleware } from "alepha/security";
import { NotFoundError } from "alepha/server";

import { LoreAiContext } from "./LoreAiContext.ts";
import { LoreAiSwitch } from "./LoreAiSwitch.ts";

/**
 * The framework's assistant endpoints behind Lore's switch (#Q3207).
 *
 * Any signed-in user may talk to the assistant (owner, 2026-11-08): what it
 * may then do is each tool's own gate. With `AI_ASSISTANT_ENABLED` off, every
 * endpoint (`chat`, `resume`, `list`, `detail`) answers 404 to a signed-in
 * caller, as if the module were not mounted. A signed-out caller is refused
 * first, with a 401, whatever the switch says.
 *
 * A turn of the dock is held to the project of the page it was sent from,
 * as a room's run is to its room's (#Q4611): a write that runs with no card
 * must not reach another project because the model named one. A tool that
 * resolves any other project is refused, `feedback_submit` excepted, which
 * waits on its card.
 */
export class LoreAiController extends AiController {
  protected override guard(_endpoint: AiEndpoint): SecureMiddleware {
    // Injected here, not read from a field: the base class calls this while
    // its own fields are built, before this class's exist.
    const assistantSwitch = $inject(LoreAiSwitch);
    return $secure({
      guard: () => {
        if (!assistantSwitch.enabled) {
          throw new NotFoundError("Not found");
        }
        return true;
      },
    });
  }

  protected override chatGate(): ProvidingMiddleware<any> {
    return this.pinned(super.chatGate());
  }

  protected override resumeGate(): ProvidingMiddleware<any> {
    return this.pinned(super.resumeGate());
  }

  /**
   * `gate`, then the rest of the turn inside `McpProjectScope.pinned` to
   * the project the turn's page context names. With none, nothing is
   * offered (`LoreAiToolAccess`), so nothing is pinned.
   */
  protected pinned<T extends ProvidingMiddleware<any>>(gate: T): T {
    const scope = $inject(McpProjectScope);
    const pages = $inject(LoreAiContext);
    const middleware = (<H extends (...args: any[]) => any>(handler: H): H =>
      gate(((...args: any[]) => {
        const projectId = pages.projectIdOf(args[0]?.body?.context);
        return projectId === undefined
          ? handler(...args)
          : scope.pinned(projectId, () => handler(...args));
      }) as H)) as T;
    return Object.assign(middleware, gate);
  }
}
