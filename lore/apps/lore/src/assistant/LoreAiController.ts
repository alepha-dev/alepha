import { ChatAgentService } from "@lore/chat/api";
import {
  LorePermissions,
  McpProjectScope,
  ProjectSecurityService,
} from "@lore/core/api";
import { $inject, type ProvidingMiddleware } from "alepha";
import type { AiPageContext } from "alepha/ai";
import {
  AiController,
  type AiEndpoint,
  type AiTurnOverrides,
} from "alepha/api/ai";
import {
  $secure,
  type SecureMiddleware,
  type UserAccountToken,
} from "alepha/security";
import { BadRequestError, ForbiddenError, NotFoundError } from "alepha/server";

import { LoreAiContext } from "./LoreAiContext.ts";
import { LoreAiSwitch } from "./LoreAiSwitch.ts";
import { LoreChatResponder } from "./LoreChatResponder.ts";

/**
 * The framework's assistant endpoints behind Lore's switch (#Q3207).
 *
 * Only a caller holding `ai:chat` may talk to the assistant (#Q4783, folio
 * #F1580): every realm role holds it today, and it stays a permission so
 * a role can be denied it. It replaces "any signed-in user may" (owner,
 * 2026-11-08). What it may then do is each tool's own gate. Every endpoint
 * (`chat`, `resume`, `list`, `detail`) answers 401 to a signed-out caller,
 * 403 to one without `ai:chat`, and 404 with `AI_ASSISTANT_ENABLED` off, as
 * if the module were not mounted.
 *
 * A turn runs inside a project only: one whose page names no project is
 * refused with a 400, and one naming a project the caller is not a member of
 * with the 404 any project they cannot see answers (#Q4783). The turn is then
 * held to that project, as a room's run is to its room's (#Q4611): a write
 * that runs with no card must not reach another project because the model
 * named one. A tool that resolves any other project is refused,
 * `feedback_submit` excepted, which waits on its card. The caller's own
 * budget pays for it.
 */
export class LoreAiController extends AiController {
  protected override guard(_endpoint: AiEndpoint): SecureMiddleware {
    // Injected here, not read from a field: the base class calls this while
    // its own fields are built, before this class's exist.
    const assistantSwitch = $inject(LoreAiSwitch);
    return $secure({
      permissions: [LorePermissions.AI_CHAT],
      guard: () => {
        if (!assistantSwitch.enabled) {
          throw new NotFoundError("Not found");
        }
        return true;
      },
    });
  }

  protected readonly agents = $inject(ChatAgentService);
  protected readonly responder = $inject(LoreChatResponder);
  protected readonly pages = $inject(LoreAiContext);
  protected readonly members = $inject(ProjectSecurityService);

  /**
   * A turn of the panel with a project's chat agent picked (#Q4827): the
   * body's `persona` is the agent's id, and the turn runs as that agent,
   * with its playbook, model, tools and memory, as a mention in a room
   * does (`LoreChatResponder.overrides`). Under the same rules as a
   * mention: Chat on in the project (else a 400) and `chat:write` for the
   * caller (else a 403); an agent deleted or of another project is a 404,
   * and the panel
   * falls back to Lore. The turn stays the caller's, on their own budget.
   */
  protected override async overrides(
    body: { persona?: string; context?: AiPageContext },
    user: UserAccountToken,
  ): Promise<AiTurnOverrides> {
    if (!body.persona) return {};
    const projectId = this.pages.projectIdOf(body.context);
    if (projectId === undefined) {
      throw new BadRequestError(
        "The assistant works inside a project: open one and ask again",
      );
    }
    await this.members.assertCapability(projectId, "chat", {
      action: "talk to a chat agent",
    });
    if (!(await this.members.holds(projectId, user.id, "chat:write"))) {
      throw new ForbiddenError(
        "Talking to a chat agent needs the chat:write permission here",
      );
    }
    const agent = await this.agents.persona(projectId, body.persona);
    return this.responder.overrides(
      agent,
      user,
      body.context ?? { data: { projectId } },
      projectId,
      "panel",
    );
  }

  /**
   * A panel conversation belongs to the project of the turn that started
   * it (#Q4884), as the page context names it: the one `pinned` checked
   * the caller is a member of, never the body's own `scope`. The panel's
   * history lists one project's conversations with the picked agent.
   */
  protected override async scopeOf(body: {
    context?: AiPageContext;
  }): Promise<string | undefined> {
    const projectId = this.pages.projectIdOf(body.context);
    return projectId === undefined ? undefined : String(projectId);
  }

  protected override chatGate(): ProvidingMiddleware<any> {
    return this.pinned(super.chatGate());
  }

  protected override resumeGate(): ProvidingMiddleware<any> {
    return this.pinned(super.resumeGate());
  }

  /**
   * The turn's project, checked, then `gate`, then the rest of the turn
   * inside `McpProjectScope.pinned` to that project, paid by the caller.
   *
   * The project is the one the turn's page context names, and the caller
   * must be a member of it: the client sends the id, so it is never trusted
   * on its own (#Q4783). Checked before `gate`, so a refused turn creates
   * no conversation and claims no call.
   */
  protected pinned<T extends ProvidingMiddleware<any>>(gate: T): T {
    const scope = $inject(McpProjectScope);
    const pages = $inject(LoreAiContext);
    const projects = $inject(ProjectSecurityService);
    const middleware = (<H extends (...args: any[]) => any>(handler: H): H => {
      const gated = gate(((...args: any[]) => {
        const projectId = pages.projectIdOf(args[0]?.body?.context);
        return scope.pinned(projectId!, () => handler(...args));
      }) as H);
      return (async (...args: any[]) => {
        const projectId = pages.projectIdOf(args[0]?.body?.context);
        if (projectId === undefined) {
          throw new BadRequestError(
            "The assistant works inside a project: open one and ask again",
          );
        }
        const userId: string | undefined = args[0]?.user?.id;
        if (!userId || !(await projects.isMemberById(projectId, userId))) {
          throw new NotFoundError("Project not found");
        }
        return gated(...args);
      }) as unknown as H;
    }) as T;
    return Object.assign(middleware, gate);
  }
}
