import {
  LoreDatabase,
  ProjectEventCatalog,
  ProjectEvents,
} from "@lore/core/api";
import type { Project } from "@lore/core/schemas";
import { formatReference } from "@lore/core/web";
import { $inject } from "alepha";

import type { UseCase } from "../entities/useCases.ts";

/**
 * `usecase.validation_requested` (#Q4802): somebody asked for a use case to
 * be validated. It used to push a message to every member holding
 * `usecase:validate`, whether they had asked for one or not; it is now an
 * ordinary event, and only a subscription to it tells anyone. No member is
 * subscribed by default.
 */
export class UseCaseProjectEvents {
  public static readonly VALIDATION_REQUESTED = "usecase.validation_requested";

  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly events = $inject(ProjectEvents);
  protected readonly database = $inject(LoreDatabase);

  constructor() {
    this.catalog.register({
      name: UseCaseProjectEvents.VALIDATION_REQUESTED,
      label: "Use case validation requested",
      resource: "usecases",
      subject: "usecase",
      fields: {
        reference: "text",
        number: "number",
        requester_id: "member",
      },
      needs: { capability: "plan", option: "requirements" },
      permission: "usecase:read",
      message: (it) => ({
        title: `Validation requested on ${this.text(it.reference)}: ${this.text(it.title)}`,
        text: "A use case waits for somebody who may validate it.",
      }),
    });
  }

  /**
   * Records the request, and its delivery job when somebody subscribed.
   */
  public async validationRequested(
    project: Project,
    useCase: UseCase,
    requesterId: string,
  ): Promise<void> {
    const slug = project.slug || `project-${project.id}`;
    const recorded = await this.events.emit({
      projectId: project.id,
      name: UseCaseProjectEvents.VALIDATION_REQUESTED,
      subjectId: useCase.number,
      actorId: requesterId,
      fields: {
        project: project.title,
        title: useCase.title,
        url: `/${slug}/requirements/use-cases/${useCase.number}`,
        reference: formatReference("usecase", useCase.number),
        number: useCase.number,
        requester_id: requesterId,
      },
    });
    await this.database.batch(recorded.statements);
    await recorded.committed();
  }

  protected text(value: string | number | boolean | null | undefined): string {
    return value === null || value === undefined ? "" : String(value);
  }
}
