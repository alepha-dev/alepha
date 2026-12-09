import {
  ExportBundle,
  type ExportFile,
  ExportFrontmatter,
} from "@lore/core/api";
import { $inject } from "alepha";

/**
 * One epic as a project export writes it (#E198), with the quests it holds
 * and the folios it files, already read.
 */
export interface EpicExportInput {
  number: number;
  title: string;
  status: string;
  /**
   * The number of the epic this one waits on.
   */
  dependsOn?: number;
  release?: string;
  createdAt: string;
  updatedAt?: string;
  startedAt?: string;
  completedAt?: string;
  description: string;
  quests: Array<{ shortId: number; title: string; status: string }>;
  folios: Array<{ shortId: number; title: string }>;
}

/**
 * Writes an epic as `epics/E<n>.md` (#E198): YAML frontmatter for its
 * fields, its description, then its quests and its folios as `[[#Q123]]`
 * and `[[#F52]]` references, the grammar Lore reads back.
 *
 * Pure: no read, no permission check.
 */
export class EpicMarkdownWriter {
  protected readonly frontmatter = $inject(ExportFrontmatter);
  protected readonly bundle = $inject(ExportBundle);

  public path(number: number): string {
    return `epics/E${number}.md`;
  }

  public file(epic: EpicExportInput): ExportFile {
    return this.bundle.text(this.path(epic.number), () => this.write(epic));
  }

  public write(epic: EpicExportInput): string {
    const out = [
      this.frontmatter.write({
        number: epic.number,
        title: epic.title,
        status: epic.status,
        dependsOn: epic.dependsOn,
        release: epic.release,
        createdAt: epic.createdAt,
        updatedAt: epic.updatedAt,
        startedAt: epic.startedAt,
        completedAt: epic.completedAt,
      }),
      "",
      `# E${epic.number} ${epic.title}`,
    ];

    const description = epic.description.trim();
    if (description) out.push("", description);

    if (epic.quests.length > 0) {
      out.push("", "## Quests", "");
      for (const quest of epic.quests) {
        out.push(
          `- [[#Q${quest.shortId}]] ${this.oneLine(quest.title)} (${quest.status})`,
        );
      }
    }

    if (epic.folios.length > 0) {
      out.push("", "## Folios", "");
      for (const folio of epic.folios) {
        out.push(`- [[#F${folio.shortId}]] ${this.oneLine(folio.title)}`);
      }
    }

    out.push("");
    return out.join("\n");
  }

  protected oneLine(text: string): string {
    return text.replace(/\s*[\r\n]+\s*/g, " ").trim();
  }
}
