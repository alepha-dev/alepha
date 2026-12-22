import { JobKeyService } from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { $repository, DatabaseProvider, DbConflictError } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import {
  type CodeCommitStatusRow,
  codeCommitStatuses,
} from "../entities/codeCommitStatuses.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import type { CodeCommitStatus } from "../schemas/codeCommitStatusSchema.ts";
import type { CodeCommitStatusSet } from "../schemas/codeCommitStatusSetSchema.ts";

/**
 * Commit statuses on a Lore Git repository (#Q5778, from the pull request
 * service #E246 deleted): one row per `(repository, sha, context)`, written
 * by Lore CI for each job of a run and by a member (`code_status_set`,
 * `lore code status`). An agent job never writes one.
 */
export class CodeCommitStatusService {
  /**
   * The built-in Verify check's context (`CiOrchestratorService`).
   */
  public static readonly VERIFY_CONTEXT = "verify";

  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly statuses = $repository(codeCommitStatuses);

  public async listStatuses(
    repository: CodeRepository,
    sha: string,
  ): Promise<CodeCommitStatus[]> {
    const cleanSha = this.assertSha(sha);
    const rows = await this.statuses.findMany({
      where: {
        repositoryId: { eq: repository.id },
        sha: { eq: cleanSha },
      },
      orderBy: [{ column: "context", direction: "asc" }],
    });
    return rows.map((row) => this.statusResource(row));
  }

  public async setStatus(
    repository: CodeRepository,
    sha: string,
    user: UserAccountToken | undefined,
    input: CodeCommitStatusSet,
    options: { allowSystem?: boolean; projectSlug?: string } = {},
  ): Promise<CodeCommitStatus> {
    const [saved] = await this.setStatuses(
      repository,
      sha,
      user,
      [input],
      options,
    );
    return saved;
  }

  /**
   * Batched commit-status upsert for a single `(repository, sha)` (#Q5677):
   * validates all inputs, performs one `statuses.findMany`, batches inserts
   * with `createMany`.
   */
  public async setStatuses(
    repository: CodeRepository,
    sha: string,
    user: UserAccountToken | undefined,
    inputs: CodeCommitStatusSet[],
    options: { allowSystem?: boolean; projectSlug?: string } = {},
  ): Promise<CodeCommitStatus[]> {
    if (!options.allowSystem) {
      await this.refuseJobKey(user, "set commit statuses");
      // The default branch's gate reads `verify` (#Q5851): only Lore's
      // built-in check writes it.
      if (
        inputs.some(
          (input) =>
            input.context.trim() === CodeCommitStatusService.VERIFY_CONTEXT,
        )
      ) {
        throw new ForbiddenError(
          `The "${CodeCommitStatusService.VERIFY_CONTEXT}" status is Lore's built-in check's own: it cannot be set by hand`,
        );
      }
    }
    const cleanSha = this.assertSha(sha);
    if (inputs.length === 0) return [];

    const normalized: Array<{
      context: string;
      state: CodeCommitStatusSet["state"];
      description: string | undefined;
      targetUrl: string | undefined;
    }> = [];
    const byContext = new Map<
      string,
      {
        context: string;
        state: CodeCommitStatusSet["state"];
        description: string | undefined;
        targetUrl: string | undefined;
      }
    >();
    for (const input of inputs) {
      const item = this.normalizeStatusInput(input);
      normalized.push(item);
      byContext.set(item.context, item);
    }
    const uniqueItems = [...byContext.values()];

    // Two CI jobs of one run finishing together may both create the same
    // new context: the loser's insert hits the unique index, and the retry
    // reads the winner's row and updates it (#Q5728, ported in #Q5793).
    const runTx = () =>
      this.database.transactional(async () => {
        const existingForSha = await this.statuses.findMany({
          where: {
            repositoryId: { eq: repository.id },
            sha: { eq: cleanSha },
          },
        });
        const existingMap = new Map<string, CodeCommitStatusRow>(
          existingForSha.map((row) => [row.context, row]),
        );

        const toCreate: Array<{
          id: string;
          repositoryId: number;
          sha: string;
          context: string;
          state: CodeCommitStatusSet["state"];
          description?: string;
          targetUrl?: string;
          createdBy?: string;
        }> = [];
        const toUpdate: Array<{
          existing: CodeCommitStatusRow;
          item: (typeof uniqueItems)[number];
        }> = [];

        for (const item of uniqueItems) {
          const existing = existingMap.get(item.context);
          if (existing) {
            toUpdate.push({ existing, item });
          } else {
            toCreate.push({
              id: crypto.randomUUID(),
              repositoryId: repository.id,
              sha: cleanSha,
              context: item.context,
              state: item.state,
              ...(item.description !== undefined
                ? { description: item.description }
                : {}),
              ...(item.targetUrl ? { targetUrl: item.targetUrl } : {}),
              ...(user?.id ? { createdBy: user.id } : {}),
            });
          }
        }

        const savedMap = new Map<string, CodeCommitStatusRow>();
        if (toCreate.length > 0) {
          const createdRows = await this.statuses.createMany(toCreate);
          for (const row of createdRows) {
            savedMap.set(row.context, row);
            existingMap.set(row.context, row);
          }
        }
        for (const { existing, item } of toUpdate) {
          const nextDescription =
            item.description !== undefined ? item.description : undefined;
          const nextTargetUrl = item.targetUrl || undefined;
          const unchanged =
            existing.state === item.state &&
            (existing.description ?? undefined) === nextDescription &&
            (existing.targetUrl ?? undefined) === nextTargetUrl &&
            (!user?.id || existing.createdBy === user.id);
          if (unchanged) {
            savedMap.set(existing.context, existing);
            continue;
          }
          const updated = await this.statuses.updateById(existing.id, {
            state: item.state,
            description:
              item.description !== undefined
                ? item.description
                : (null as never),
            targetUrl: item.targetUrl ? item.targetUrl : (null as never),
            ...(user?.id ? { createdBy: user.id } : {}),
          });
          savedMap.set(updated.context, updated);
          existingMap.set(updated.context, updated);
        }

        return { savedByContext: savedMap };
      });
    let result:
      | { savedByContext: Map<string, CodeCommitStatusRow> }
      | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await runTx();
        break;
      } catch (error) {
        if (attempt < 2 && error instanceof DbConflictError) continue;
        throw error;
      }
    }
    const { savedByContext } = result!;

    return normalized.map((item) =>
      this.statusResource(savedByContext.get(item.context)!),
    );
  }

  /**
   * The built-in check's result on each of `shas` that has one, in one read.
   */
  public async verifyOf(
    repositoryId: number,
    shas: string[],
  ): Promise<Map<string, CodeCommitStatus>> {
    const unique = [...new Set(shas)];
    if (unique.length === 0) return new Map();
    const rows = await this.statuses.findMany({
      where: {
        repositoryId: { eq: repositoryId },
        sha: { inArray: unique },
        context: { eq: CodeCommitStatusService.VERIFY_CONTEXT },
      },
    });
    return new Map(rows.map((row) => [row.sha, this.statusResource(row)]));
  }

  protected normalizeStatusInput(input: CodeCommitStatusSet): {
    context: string;
    state: CodeCommitStatusSet["state"];
    description: string | undefined;
    targetUrl: string | undefined;
  } {
    const context = input.context.trim();
    if (!context) {
      throw new BadRequestError("Commit status context cannot be blank.");
    }
    const targetUrl =
      input.targetUrl !== undefined ? input.targetUrl.trim() : undefined;
    if (targetUrl) {
      let hasDisallowedChar = false;
      for (let i = 0; i < targetUrl.length; i++) {
        const code = targetUrl.charCodeAt(i);
        if (code <= 0x20 || code === 0x7f) {
          hasDisallowedChar = true;
          break;
        }
      }
      const isRelativePath =
        targetUrl.startsWith("/") &&
        !targetUrl.startsWith("//") &&
        !hasDisallowedChar;
      if (!isRelativePath) {
        let parsed: URL;
        try {
          parsed = new URL(targetUrl);
        } catch {
          throw new BadRequestError(
            "Commit status targetUrl must be a valid http(s) URL or same-origin relative path.",
          );
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new BadRequestError(
            "Commit status targetUrl must use http or https.",
          );
        }
      }
    }
    return {
      context,
      state: input.state,
      description: input.description,
      targetUrl,
    };
  }

  protected async refuseJobKey(
    user: UserAccountToken | undefined,
    action: string,
  ): Promise<void> {
    const keys = this.alepha.inject(JobKeyService);
    const key =
      (user ? await keys.scopeOf(user).catch(() => undefined) : undefined) ??
      (await keys.current().catch(() => undefined));
    if (!key || keys.isChatCall(key)) return;
    throw new ForbiddenError(
      `An agent job cannot ${action}: only a member or Lore itself may do that`,
    );
  }

  protected assertSha(raw: string): string {
    const sha = raw.trim().toLowerCase();
    if (!GitBackend.isSha(sha)) {
      throw new BadRequestError(`Invalid commit sha "${raw}".`);
    }
    return sha;
  }

  protected statusResource(row: CodeCommitStatusRow): CodeCommitStatus {
    return {
      id: row.id,
      repositoryId: row.repositoryId,
      sha: row.sha,
      context: row.context,
      state: row.state,
      ...(row.description !== undefined
        ? { description: row.description }
        : {}),
      ...(row.targetUrl !== undefined ? { targetUrl: row.targetUrl } : {}),
      ...(row.createdBy !== undefined ? { createdBy: row.createdBy } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
