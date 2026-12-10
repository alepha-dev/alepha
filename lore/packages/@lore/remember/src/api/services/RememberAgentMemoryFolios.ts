import {
  AgentMemoryFolioPort,
  type AgentMemoryFolioStore,
  ProjectSecurityService,
} from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { FolioController } from "../controllers/FolioController.ts";
import { folios } from "../entities/folios.ts";
import { FolioDirectoryService } from "./FolioDirectoryService.ts";

/**
 * Remember's implementation of core's `AgentMemoryFolioPort` (#Q4897): backs
 * `@lore/chat` agent memory folios with real Remember folios, preserving gates,
 * revision history, and search indexing without `@lore/chat` importing
 * `@lore/remember`.
 */
export class RememberAgentMemoryFolios implements AgentMemoryFolioStore {
  protected readonly alepha = $inject(Alepha);
  protected readonly port = $inject(AgentMemoryFolioPort);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly folios = $repository(folios);

  constructor() {
    this.port.register(this);
  }

  public async readText(
    projectId: number,
    folioId: string,
  ): Promise<{ shortId: number; content: string } | undefined> {
    const folio = await this.live(projectId, folioId);
    if (!folio || folio.type !== "text" || folio.protected) return undefined;
    return { shortId: folio.shortId, content: folio.content };
  }

  public async createInDirectory(input: {
    projectId: number;
    directory: string;
    title: string;
    summary: string;
    user: UserAccountToken;
  }): Promise<string> {
    const enabled = await this.security.capabilitiesOf(input.projectId);
    if (!("remember" in enabled)) {
      throw new BadRequestError("Folios are not enabled on this project");
    }
    if (
      !this.security.bypassesMembership(input.user) &&
      !(await this.security.holds(
        input.projectId,
        input.user.id,
        "folio:write",
      ))
    ) {
      throw new ForbiddenError("You do not have permission to write folios");
    }
    const folio = this.alepha.inject(FolioController);
    const saved = await folio.create.run(
      {
        body: {
          projectId: input.projectId,
          title: input.title,
          directoryId: await this.directory(input.projectId, input.directory),
          content: "",
          summary: input.summary,
        },
      },
      { user: input.user },
    );
    return saved.id;
  }

  public async updateText(input: {
    projectId: number;
    folioId: string;
    content: string;
    user: UserAccountToken;
  }): Promise<{ id: string; shortId: number }> {
    const folio = await this.live(input.projectId, input.folioId);
    if (!folio || folio.type !== "text" || folio.protected) {
      throw new BadRequestError(
        "This agent's memory folio is not a plain text folio any more: a member can make it one again, or remove it so a new one is created.",
      );
    }
    const saved = await this.alepha
      .inject(FolioController)
      .update.run(
        { params: { id: folio.id }, body: { content: input.content } },
        { user: input.user },
      );
    return { id: saved.id, shortId: saved.shortId };
  }

  public async shortIds(
    projectId: number,
    folioIds: string[],
  ): Promise<Record<string, number>> {
    if (!folioIds.length) return {};
    const enabled = await this.security.capabilitiesOf(projectId);
    if (!("remember" in enabled)) return {};
    const rows = await this.folios.findMany({
      where: { id: { inArray: folioIds }, projectId: { eq: projectId } },
    });
    return Object.fromEntries(rows.map((it) => [it.id, it.shortId]));
  }

  protected async directory(projectId: number, name: string): Promise<string> {
    const directories = this.alepha.inject(FolioDirectoryService);
    const root = await directories.listChildren(projectId, undefined);
    const normalized = name.trim().toLowerCase();
    const found = root.find(
      (it) => it.name.trim().toLowerCase() === normalized,
    );
    if (found) return found.id;
    const created = await directories.create({
      projectId,
      name,
    });
    return created.id;
  }

  protected async live(projectId: number, folioId: string) {
    const folio = await this.folios.findOne({
      where: { id: { eq: folioId }, projectId: { eq: projectId } },
    });
    return folio ?? undefined;
  }
}
