import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import {
  personaAppCopiesSchema,
  personaAppCopySchema,
  personaChangesSchema,
  personaShowcaseSchema,
} from "../schemas/personaInsightSchemas.ts";
import { PersonaInsightService } from "../services/PersonaInsightService.ts";

/**
 * A persona's scope changes, where "Open as" leads, and its showcase
 * (#E153). Reads only, open to `persona:read`.
 */
export class PersonaInsightController {
  protected readonly insights = $inject(PersonaInsightService);

  protected ownsProject() {
    return $ownsProject({ requires: "persona:read", param: "projectId" });
  }

  getPersonaChanges = $action({
    method: "GET",
    path: "/getPersonaChanges/:projectId/:number",
    use: [this.ownsProject()],
    schema: {
      params: z.object({ projectId: z.integer(), number: z.integer() }),
      response: personaChangesSchema,
    },
    handler: async ({ params }) =>
      await this.insights.changesOf(
        await this.insights.personaByNumber(params.projectId, params.number),
      ),
  });

  getPersonaAppCopies = $action({
    method: "GET",
    path: "/getPersonaAppCopies/:projectId",
    use: [this.ownsProject()],
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: personaAppCopiesSchema,
    },
    handler: async ({ params }) =>
      await this.insights.appCopiesOfProject(params.projectId),
  });

  getPersonaAppCopy = $action({
    method: "GET",
    path: "/getPersonaAppCopy/:projectId/:number",
    use: [this.ownsProject()],
    schema: {
      params: z.object({ projectId: z.integer(), number: z.integer() }),
      response: personaAppCopySchema,
    },
    handler: async ({ params }) =>
      await this.insights.appCopyOf(
        await this.insights.personaByNumber(params.projectId, params.number),
      ),
  });

  getPersonaShowcase = $action({
    method: "GET",
    path: "/getPersonaShowcase/:projectId/:number",
    use: [this.ownsProject()],
    schema: {
      params: z.object({ projectId: z.integer(), number: z.integer() }),
      response: personaShowcaseSchema,
    },
    handler: async ({ params }) =>
      await this.insights.showcaseOf(
        await this.insights.personaByNumber(params.projectId, params.number),
      ),
  });
}
