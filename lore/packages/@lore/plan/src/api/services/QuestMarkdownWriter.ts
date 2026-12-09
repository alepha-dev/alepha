import {
  ExportBundle,
  type ExportFile,
  ExportFrontmatter,
} from "@lore/core/api";
import { $inject } from "alepha";

/**
 * One quest as a project export writes it (#E198): its fields already read,
 * people already named as the exporter may see them.
 */
export interface QuestExportInput {
  shortId: number;
  title: string;
  status: string;
  priority: string;
  size: number;
  area: string;
  tags: string[];
  /**
   * The number of the epic the quest is filed under.
   */
  epic?: number;
  /**
   * The release's tag, its identity in the project.
   */
  release?: string;
  createdBy?: string;
  acceptedBy?: string;
  completedBy?: string;
  createdAt: string;
  updatedAt?: string;
  acceptedAt?: string;
  completedAt?: string;
  dueAt?: string;
  description: string;
  objectives: Array<{
    title: string;
    completed: boolean;
    waivedReason?: string;
  }>;
  completionMessage?: string;
  comments: Array<{ author: string; createdAt: string; body: string }>;
}

/**
 * Writes a quest as `quests/Q<n>.md` (#E198): YAML frontmatter for its
 * fields, then its description, its objectives as a checklist, its
 * completion note and its comments in order.
 *
 * Pure: no read, no permission check. The export job reads and gates.
 */
export class QuestMarkdownWriter {
  protected readonly frontmatter = $inject(ExportFrontmatter);
  protected readonly bundle = $inject(ExportBundle);

  public path(shortId: number): string {
    return `quests/Q${shortId}.md`;
  }

  public file(quest: QuestExportInput): ExportFile {
    return this.bundle.text(this.path(quest.shortId), () => this.write(quest));
  }

  /**
   * The quest's file, its fields read only when the archive reaches it.
   */
  public lazyFile(
    shortId: number,
    load: () => Promise<QuestExportInput>,
  ): ExportFile {
    return this.bundle.lazyText(this.path(shortId), async () =>
      this.write(await load()),
    );
  }

  public write(quest: QuestExportInput): string {
    const out = [
      this.frontmatter.write({
        shortId: quest.shortId,
        title: quest.title,
        status: quest.status,
        priority: quest.priority,
        size: quest.size,
        area: quest.area,
        tags: quest.tags,
        epic: quest.epic,
        release: quest.release,
        createdBy: quest.createdBy,
        acceptedBy: quest.acceptedBy,
        completedBy: quest.completedBy,
        createdAt: quest.createdAt,
        updatedAt: quest.updatedAt,
        acceptedAt: quest.acceptedAt,
        completedAt: quest.completedAt,
        dueAt: quest.dueAt,
      }),
      "",
      `# Q${quest.shortId} ${quest.title}`,
    ];

    const description = quest.description.trim();
    if (description) out.push("", description);

    if (quest.objectives.length > 0) {
      out.push("", "## Objectives", "");
      for (const objective of quest.objectives) {
        const waived = objective.waivedReason
          ? ` (waived: ${this.oneLine(objective.waivedReason)})`
          : "";
        out.push(
          `- [${objective.completed ? "x" : " "}] ${this.oneLine(objective.title)}${waived}`,
        );
      }
    }

    const completion = quest.completionMessage?.trim();
    if (completion) out.push("", "## Completion", "", completion);

    if (quest.comments.length > 0) {
      out.push("", "## Comments");
      for (const comment of quest.comments) {
        out.push(
          "",
          `### ${this.oneLine(comment.author)}, ${comment.createdAt}`,
          "",
          comment.body.trim(),
        );
      }
    }

    out.push("");
    return out.join("\n");
  }

  /**
   * A checklist item or a heading is one line: a line break inside it would
   * end the item and start a paragraph.
   */
  protected oneLine(text: string): string {
    return text.replace(/\s*[\r\n]+\s*/g, " ").trim();
  }
}
