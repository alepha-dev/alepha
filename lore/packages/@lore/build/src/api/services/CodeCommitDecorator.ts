import { BotSignatures, CommitReferenceRegistry } from "@lore/core/api";
import { $inject, type Infer } from "alepha";
import type { UserAccountToken } from "alepha/security";

import type { CodeCommitRow } from "../entities/codeCommits.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import type { codeLogEntrySchema } from "../schemas/codeLogEntrySchema.ts";
import { CodeAuthors } from "./CodeAuthors.ts";
import { CodeBots } from "./CodeBots.ts";
import { CodeCommitStatusService } from "./CodeCommitStatusService.ts";

/**
 * Index rows as history entries: who wrote each (a member, a bot), the
 * quests it landed on, and its Verify result. One read of each kind for the
 * whole list, whatever its length.
 */
export class CodeCommitDecorator {
  protected readonly authors = $inject(CodeAuthors);
  protected readonly references = $inject(CommitReferenceRegistry);
  protected readonly statuses = $inject(CodeCommitStatusService);
  protected readonly signatures = $inject(BotSignatures);

  public async decorate(
    repository: CodeRepository,
    commits: CodeCommitRow[],
    reader?: UserAccountToken,
  ): Promise<Infer<typeof codeLogEntrySchema>[]> {
    if (commits.length === 0) return [];
    const shas = commits.map((it) => it.sha);
    const [quests, members, verify] = await Promise.all([
      this.references.questsForCommits(repository.projectId, shas),
      this.authors.of(
        repository.projectId,
        commits.map((it) => it.authorEmail),
      ),
      this.statuses.verifyOf(repository.id, shas),
    ]);
    const jobOf = (row: CodeCommitRow) =>
      quests.get(row.sha)?.find((it) => it.jobId)?.jobId;
    const written = commits.filter((it) =>
      CodeBots.wrote(it.authorName, it.authorEmail),
    );
    const bots = await this.signatures.ofJobs(
      repository.projectId,
      reader,
      written.flatMap((it) => jobOf(it) ?? []),
    );
    return commits.map((row) => {
      const status = verify.get(row.sha);
      const job = jobOf(row);
      return {
        sha: row.sha,
        subject: row.subject,
        authorName: row.authorName,
        authorEmail: row.authorEmail,
        authoredAt: row.authoredAt,
        committedAt: row.committedAt,
        parents: row.parents,
        quests: (quests.get(row.sha) ?? []).map((it) => ({
          number: it.number,
          title: it.title,
          status: it.status,
        })),
        member: members.get(row.authorEmail.toLowerCase()),
        ...(CodeBots.wrote(row.authorName, row.authorEmail)
          ? { bot: (job && bots.get(job)) || { name: row.authorName } }
          : {}),
        ...(status
          ? { verify: { state: status.state, targetUrl: status.targetUrl } }
          : {}),
      };
    });
  }
}
