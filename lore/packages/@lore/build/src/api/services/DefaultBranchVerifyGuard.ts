import { auditActor, auditScope, ProjectSecurityService } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { codeCommitStatuses } from "../entities/codeCommitStatuses.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { BuildAudits } from "./BuildAudits.ts";
import { CiOrchestratorService } from "./CiOrchestratorService.ts";
import { type GitRefCommand, GitReceivePack } from "./GitReceivePack.ts";
import { LoreJsonService } from "./LoreJsonService.ts";

/**
 * The default branch is protected server side (#Q5851, epic #E248): when
 * the project has a `verify` command (`lore.json`'s, or the script of the
 * default branch's `package.json`, #Q6183), `git-receive-pack` refuses
 * an update of the default branch unless the new tip carries a `passing`
 * status in context `verify`.
 *
 * - The lander's fast-forward passes: it pushes the very sha the built-in
 *   check verified on `lore/land`.
 * - Creating the default branch on an empty repository is not blocked, so
 *   a first `lore code import` passes.
 * - The owner's escape hatch is the push option `lore.skip-verify`, or an
 *   import (`lore code import`, push option `lore-import`) moving an existing
 *   default branch: honoured for the owner rank only, never for a job's git
 *   token, and written to the audit log. Any other pusher's option is
 *   ignored, so a member cannot pass the check by calling a push an import.
 */
export class DefaultBranchVerifyGuard {
  public static readonly SKIP_OPTION = "lore.skip-verify";
  public static readonly IMPORT_OPTION = "lore-import";

  protected readonly loreJson = $inject(LoreJsonService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly audits = $inject(BuildAudits);
  protected readonly statuses = $repository(codeCommitStatuses);

  public async refusal(input: {
    repository: CodeRepository;
    commands: GitRefCommand[];
    pushOptions: string[];
    user?: UserAccountToken;
    viaJobToken: boolean;
  }): Promise<string | undefined> {
    const head = `refs/heads/${input.repository.defaultBranch}`;
    const update = input.commands.find(
      (command) =>
        command.ref === head &&
        command.oldId !== GitReceivePack.ZERO &&
        command.newId !== GitReceivePack.ZERO,
    );
    if (!update) return undefined;
    const config = await this.loreJson.forRepository(input.repository);
    if (!config.verify) return undefined;
    if (await this.verified(input.repository, update.newId)) return undefined;
    // The owner's escape hatch: `lore.skip-verify`, or an import moving an
    // existing default branch (creating it never reaches here). Any other
    // pusher's option changes nothing, and a job's token never passes.
    const skip = input.pushOptions.includes(
      DefaultBranchVerifyGuard.SKIP_OPTION,
    );
    const imported = input.pushOptions.includes(
      DefaultBranchVerifyGuard.IMPORT_OPTION,
    );
    if (
      (skip || imported) &&
      !input.viaJobToken &&
      input.user &&
      (await this.security.ownedProjectIds(input.user.id)).has(
        input.repository.projectId,
      )
    ) {
      await this.audits.code.logSuccess("skip-verify", {
        ...auditActor(input.user),
        ...auditScope(input.repository.projectId),
        resourceType: "code",
        resourceId: input.repository.slug,
        description: `${input.repository.defaultBranch} ${update.newId.slice(0, 12)}`,
        metadata: {
          ref: head,
          oldId: update.oldId,
          newId: update.newId,
          ...(imported ? { import: true } : {}),
        },
      });
      return undefined;
    }
    return `${input.repository.defaultBranch} is protected: ${update.newId.slice(0, 12)} has no passing "${CiOrchestratorService.VERIFY_CONTEXT}" status. Lore's landing job verifies a branch on ${CiOrchestratorService.LANDING_BRANCH} and fast-forwards ${input.repository.defaultBranch}`;
  }

  /**
   * Whether `sha` carries a passing `verify` status.
   */
  public async verified(repo: CodeRepository, sha: string): Promise<boolean> {
    const row = await this.statuses.findOne({
      where: {
        repositoryId: { eq: repo.id },
        sha: { eq: sha },
        context: { eq: CiOrchestratorService.VERIFY_CONTEXT },
      },
    });
    return row?.state === "passing";
  }
}
