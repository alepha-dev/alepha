import {
  type AgentMemoryFolio,
  AgentMemoryFolioPort,
  type AgentMemoryFolioStore,
  ProjectArchiveGuard,
  ProjectSecurityService,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, DbVersionMismatchError } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, ForbiddenError } from "alepha/server";

import { folios } from "../entities/folios.ts";
import { FolioDirectoryService } from "./FolioDirectoryService.ts";
import { FolioWriteService } from "./FolioWriteService.ts";

/**
 * Remember's implementation of core's `AgentMemoryFolioPort` (#Q4897): backs
 * `@lore/chat` agent memory folios with real Remember folios, preserving gates,
 * revision history, and search indexing without `@lore/chat` importing
 * `@lore/remember`.
 */
export class RememberAgentMemoryFolios implements AgentMemoryFolioStore {
  protected readonly port = $inject(AgentMemoryFolioPort);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly archiveGuard = $inject(ProjectArchiveGuard);
  protected readonly directories = $inject(FolioDirectoryService);
  protected readonly writeService = $inject(FolioWriteService);
  protected readonly folios = $repository(folios);

  constructor() {
    this.port.register(this);
  }

  public async readText(
    projectId: number,
    folioId: string,
  ): Promise<AgentMemoryFolio | undefined> {
    const folio = await this.live(projectId, folioId);
    if (!folio || folio.type !== "text" || folio.protected) return undefined;
    return {
      shortId: folio.shortId,
      content: folio.content,
      version: folio.version,
    };
  }

  public async createInDirectory(input: {
    projectId: number;
    directory: string;
    title: string;
    summary: string;
    user: UserAccountToken;
  }): Promise<string> {
    await this.assertCanWrite(input.projectId, input.user);
    const saved = await this.writeService.create(
      {
        projectId: input.projectId,
        title: input.title,
        directoryId: await this.directory(input.projectId, input.directory),
        content: "",
        summary: input.summary,
      },
      input.user,
    );
    return saved.id;
  }

  public async updateText(input: {
    projectId: number;
    folioId: string;
    content: string;
    expectedVersion?: number;
    user: UserAccountToken;
  }): Promise<{ id: string; shortId: number; version: number }> {
    await this.assertCanWrite(input.projectId, input.user);
    const folio = await this.live(input.projectId, input.folioId);
    if (!folio || folio.type !== "text" || folio.protected) {
      throw new BadRequestError(
        "This agent's memory folio is not a plain text folio any more: a member can make it one again, or remove it so a new one is created.",
      );
    }
    try {
      const saved = await this.writeService.update(
        folio,
        { content: input.content, expectedVersion: input.expectedVersion },
        input.user,
      );
      return { id: saved.id, shortId: saved.shortId, version: saved.version };
    } catch (error) {
      // Another write landed between the read above and the save.
      if (error instanceof DbVersionMismatchError) {
        throw new ConflictError(
          "Folio version changed; re-read before writing",
        );
      }
      throw error;
    }
  }

  protected async assertCanWrite(
    projectId: number,
    user: UserAccountToken,
  ): Promise<void> {
    const project = await this.security.projects.getOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    this.archiveGuard.assertWritable(project);
    const enabled = await this.security.capabilitiesOf(projectId);
    if (!("remember" in enabled)) {
      throw new BadRequestError("Folios are not enabled on this project");
    }
    if (
      !this.security.bypassesMembership(user) &&
      !(await this.security.holds(projectId, user.id, "folio:write"))
    ) {
      throw new ForbiddenError("You do not have permission to write folios");
    }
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
    const directories = this.directories;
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
