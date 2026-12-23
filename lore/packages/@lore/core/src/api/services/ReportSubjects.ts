import { AlephaError } from "alepha";
import type { UserAccountToken } from "alepha/security";

import type { ContentReportKind } from "../schemas/contentReportKindSchema.ts";

/**
 * What can be reported (#Q6165), one entry per kind, registered at start by
 * the package that owns the content: Chat its messages, core its comments.
 */
export class ReportSubjects {
  protected readonly subjects = new Map<ContentReportKind, ReportSubject>();

  public register(subject: ReportSubject): void {
    if (this.subjects.has(subject.kind)) {
      throw new AlephaError(
        `Report subject '${subject.kind}' is registered twice`,
      );
    }
    this.subjects.set(subject.kind, subject);
  }

  public get(kind: ContentReportKind): ReportSubject | undefined {
    return this.subjects.get(kind);
  }
}

export interface ReportSubject {
  kind: ContentReportKind;
  /**
   * The content as `reader` may read it, or a thrown 404: the same one for
   * what does not exist and for what is not theirs to read. This is the
   * permission check.
   */
  load(id: string, reader: UserAccountToken): Promise<ReportedContent>;
  /**
   * Removes the content and its files, whoever wrote it. Nothing to do when
   * it is gone already.
   */
  remove(id: string): Promise<void>;
}

/**
 * What a report copies.
 */
export interface ReportedContent {
  projectId: number;
  /**
   * Where it is written, in words an admin reads. A private room is not
   * named.
   */
  place: string;
  authorId?: string;
  /**
   * The bot that wrote it, or wrote it for its author.
   */
  bot?: string;
  body: string;
  fileIds: string[];
}
