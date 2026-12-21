import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * What a project's `lore.json` tells Lore about running its code (#Q5851,
 * epic #E248): `setup` (install), `verify` (the check) and `cache`
 * (workspace paths the verify check keeps between runs).
 */
export interface LoreProjectConfig {
  setup?: string;
  verify?: string;
  cache?: string[];
}

/**
 * Reads `lore.json` from the default branch of the project's Lore
 * repository, never from the branch under test, so a job cannot rewrite its
 * own gate: a change to it takes effect once it is on the default branch.
 * Cached per default-branch tip.
 *
 * Unknown keys (the CLI's `project`, `url`, `apps`) are ignored; a key of the
 * wrong type is dropped, never fatal.
 */
export class LoreJsonService {
  public static readonly PATH = "lore.json";
  public static readonly MAX_COMMAND = 4096;
  public static readonly MAX_CACHE = 20;

  protected readonly log = $logger();
  protected readonly backend = $inject(GitBackend);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly cache = new Map<
    number,
    { tip: string; config: LoreProjectConfig }
  >();

  /**
   * The project's configuration, or an empty one without a repository, a
   * default branch or a `lore.json`.
   */
  public async forProject(projectId: number): Promise<LoreProjectConfig> {
    const repo = await this.repositories.findByProject(projectId);
    return repo ? await this.forRepository(repo) : {};
  }

  public async forRepository(repo: CodeRepository): Promise<LoreProjectConfig> {
    const tip = await this.backend
      .resolve(repo.backendRef, repo.defaultBranch)
      .catch(() => undefined);
    if (!tip) return {};
    const hit = this.cache.get(repo.id);
    if (hit?.tip === tip) return hit.config;
    const config = await this.readAt(repo, tip);
    this.cache.set(repo.id, { tip, config });
    return config;
  }

  /**
   * The configuration `lore.json` holds at `commit`.
   */
  public async readAt(
    repo: CodeRepository,
    commit: string,
  ): Promise<LoreProjectConfig> {
    const blob = await this.backend
      .file(repo.backendRef, commit, LoreJsonService.PATH, {
        maxBytes: 64 * 1024,
      })
      .catch(() => undefined);
    if (!blob || blob.kind !== "ok" || blob.binary) return {};
    try {
      return LoreJsonService.parse(new TextDecoder().decode(blob.bytes));
    } catch (error) {
      this.log.warn("lore.json is not valid JSON; it is ignored", {
        repositoryId: repo.id,
        commit,
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  /**
   * Keeps the three keys Lore reads, each only with its right type.
   */
  public static parse(text: string): LoreProjectConfig {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const json = raw as Record<string, unknown>;
    const command = (value: unknown): string | undefined =>
      typeof value === "string" &&
      value.trim() &&
      value.length <= LoreJsonService.MAX_COMMAND
        ? value.trim()
        : undefined;
    const setup = command(json.setup);
    const verify = command(json.verify);
    const cache = Array.isArray(json.cache)
      ? json.cache
          .filter(
            (it): it is string =>
              typeof it === "string" &&
              it.trim().length > 0 &&
              it.length <= 256 &&
              !it.startsWith("/") &&
              !it.split(/[\\/]/).includes(".."),
          )
          .map((it) => it.trim())
          .slice(0, LoreJsonService.MAX_CACHE)
      : [];
    return {
      ...(setup ? { setup } : {}),
      ...(verify ? { verify } : {}),
      ...(cache.length ? { cache } : {}),
    };
  }
}
