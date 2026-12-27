import {
  auditActor,
  auditScope,
  CredentialSealService,
  JobKeyService,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError, NotFoundError } from "alepha/server";

import {
  type CodeCiSecretRow,
  codeCiSecrets,
} from "../entities/codeCiSecrets.ts";
import type { CiSecretSummary } from "../schemas/ciSecretSummarySchema.ts";
import { BuildAudits } from "./BuildAudits.ts";
import { CiPipelineValidator } from "./CiPipelineValidator.ts";

/**
 * Encrypted project-level CI secrets (`code_ci_secrets`, #E231, #Q5506).
 *
 * Values are sealed via `CredentialSealService.CI_SECRETS_PURPOSE`, never
 * returned by any read endpoint, refused under all `ak_lorejob_*` job keys
 * (agent and chat), and decrypted exclusively server-side inside
 * `resolveForJob(...)` at Bay spec-pull time.
 */
export class CiSecretService {
  protected readonly secrets = $repository(codeCiSecrets);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly validator = $inject(CiPipelineValidator);
  protected readonly audits = $inject(BuildAudits);
  protected readonly jobKeys = $inject(JobKeyService);

  public async list(
    projectId: number,
    user?: UserAccountToken,
  ): Promise<CiSecretSummary[]> {
    await this.refuseJobKey(user);
    const rows = await this.secrets.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "name", direction: "asc" }],
    });
    return rows.map((row) => this.toSummary(row));
  }

  public async set(
    projectId: number,
    name: string,
    input: { value: string; protectedOnly?: boolean },
    user?: UserAccountToken,
  ): Promise<CiSecretSummary> {
    await this.refuseJobKey(user);
    this.validator.validateSecretName(name);
    if (!input.value || input.value.includes("\0")) {
      throw new BadRequestError(
        "CI secret value cannot be empty or contain NUL",
      );
    }
    const sealedValue = await this.seal.seal(
      input.value,
      CredentialSealService.CI_SECRETS_PURPOSE,
    );
    // Read for the audit's `updated` only: the write is one upsert on
    // `(projectId, name)` (#Q6422), so two first writes never collide. A
    // row kept its `protectedOnly` unless the caller names one.
    const existing = await this.secrets.findOne({
      where: { projectId: { eq: projectId }, name: { eq: name } },
    });
    const changed = {
      sealedValue,
      keyVersion: CredentialSealService.KEY_VERSION,
      ...(input.protectedOnly !== undefined
        ? { protectedOnly: input.protectedOnly }
        : {}),
      ...(user?.id ? { updatedBy: user.id } : {}),
    };
    const saved = await this.secrets.upsert(
      {
        projectId,
        name,
        ...changed,
        protectedOnly: input.protectedOnly ?? true,
      },
      { target: ["projectId", "name"], set: changed },
    );
    const protectedOnly = saved.protectedOnly;
    await this.audits.ci.logSuccess("secret-set", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "ci",
      resourceId: name,
      metadata: { name, protectedOnly, updated: Boolean(existing) },
    });
    return this.toSummary(saved);
  }

  public async delete(
    projectId: number,
    name: string,
    user?: UserAccountToken,
  ): Promise<void> {
    await this.refuseJobKey(user);
    const existing = await this.secrets.findOne({
      where: { projectId: { eq: projectId }, name: { eq: name } },
    });
    if (!existing) {
      throw new NotFoundError(`CI secret "${name}" not found`);
    }
    await this.secrets.deleteById(existing.id);
    await this.audits.ci.logSuccess("secret-delete", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "ci",
      resourceId: name,
      metadata: { name },
    });
  }

  /**
   * Server-side only: decrypts the requested CI secrets for a `kind: "ci"` job
   * at Bay spec-pull time. Enforces `protectedOnly` strictly so PRs and child
   * `ci_run` jobs can never read protected secrets.
   */
  public async resolveForJob(
    projectId: number,
    names: string[],
    context: { isProtected: boolean; ref: string },
  ): Promise<Record<string, string>> {
    if (names.length === 0) return {};
    const unique = [...new Set(names)];
    const rows = await this.secrets.findMany({
      where: {
        projectId: { eq: projectId },
        name: { inArray: unique },
      },
    });
    const byName = new Map(rows.map((row) => [row.name, row]));
    const resolved: Record<string, string> = {};
    for (const name of unique) {
      const row = byName.get(name);
      if (!row) {
        throw new BadRequestError(`Missing CI secret: ${name}`);
      }
      if (row.protectedOnly && !context.isProtected) {
        throw new ForbiddenError(
          `CI secret ${name} is protected and unavailable on non-default branch ${context.ref}`,
        );
      }
      resolved[name] = await this.seal.open(
        row.sealedValue,
        CredentialSealService.CI_SECRETS_PURPOSE,
      );
    }
    return resolved;
  }

  protected async refuseJobKey(user?: UserAccountToken): Promise<void> {
    const key =
      (user
        ? await this.jobKeys.scopeOf(user).catch(() => undefined)
        : undefined) ?? (await this.jobKeys.current().catch(() => undefined));
    if (key) {
      throw new ForbiddenError(
        "CI secrets cannot be accessed or modified using an agent or chat job key",
      );
    }
  }

  protected toSummary(row: CodeCiSecretRow): CiSecretSummary {
    return {
      id: row.id,
      name: row.name,
      protectedOnly: row.protectedOnly,
      updatedBy: row.updatedBy ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
