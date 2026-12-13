import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";

import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import { LoreReferences } from "../services/LoreReferences.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";
import { ProjectExporter } from "../services/ProjectExporter.ts";
import { QuestCommand } from "./QuestCommand.ts";

/**
 * `lore export`: a project's quests, epics and folios as a zip of Markdown
 * files with YAML frontmatter and a `manifest.json`, or its quests as CSV
 * (#E198).
 *
 * ```bash
 * lore export -p alepha
 * lore export -p alepha --quests --status todo --status in_progress -o open.zip
 * lore export -p alepha --quests --format csv -o quests.csv
 * lore export -p alepha --epic 45 --output json
 * ```
 *
 * The export runs as a job on the server; this command starts it, waits,
 * and saves the file. No kind flag means every kind the project has on and
 * the caller may read.
 */
export class ExportCommand {
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refs = $inject(LoreReferences);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly exporter = $inject(ProjectExporter);

  public readonly export = $command({
    name: "export",
    description:
      "Export a project's quests, epics and folios as a zip of Markdown files, or its quests as CSV, and save it",
    flags: z.object({
      project: z
        .text({
          aliases: ["p"],
          description: "The project, by slug or id. Defaults to LORE_PROJECT.",
        })
        .optional(),
      quests: z.boolean().describe("Export the quests.").optional(),
      epics: z.boolean().describe("Export the epics.").optional(),
      folios: z.boolean().describe("Export the folios.").optional(),
      epic: z
        .text({
          description:
            "Only this epic: 45 or E45. Its quests, the epic itself and the folios it files.",
        })
        .optional(),
      status: z
        .array(z.enum(QuestCommand.STATUSES))
        .describe(
          "Only quests in this status, repeated: draft, todo, in_progress, on_hold, landing, completed, shelved.",
        )
        .optional(),
      area: z
        .array(z.text())
        .describe("Only quests in this area, repeated.")
        .optional(),
      tag: z.text({ description: "Only quests with this tag." }).optional(),
      since: z
        .text({
          description:
            "Only what was updated at or after this date: 2026-12-01 or a full ISO instant.",
        })
        .optional(),
      format: z
        .enum(["md", "csv", "native"])
        .describe(
          "md, a zip of Markdown files (the default); csv, the quests alone as one CSV file; or native, each kind in its own format (quests and epics as CSV, folios as Markdown), as the Settings export does.",
        )
        .optional(),
      out: z
        .text({
          aliases: ["o"],
          description:
            "Where to write it: a file path, or a directory to put it in. Defaults to <project>-<date>.zip (or .csv) in the current directory.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print, root }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const kinds = (["quests", "epics", "folios"] as const).filter(
          (kind) => flags[kind],
        );
        const since = flags.since
          ? new Date(
              /^\d{4}-\d{2}-\d{2}$/.test(flags.since)
                ? `${flags.since}T00:00:00.000Z`
                : flags.since,
            )
          : undefined;
        if (since && Number.isNaN(since.valueOf())) {
          throw new UsageError(`--since ${flags.since} is not a date`);
        }
        const result = await this.exporter.run({
          projectId,
          root,
          out: flags.out,
          body: {
            ...(kinds.length ? { kinds: [...kinds] } : {}),
            ...(flags.format ? { format: flags.format } : {}),
            filters: {
              ...(flags.epic ? { epic: this.refs.epic(flags.epic) } : {}),
              ...(flags.status?.length ? { status: flags.status } : {}),
              ...(flags.area?.length ? { area: flags.area } : {}),
              ...(flags.tag ? { tag: flags.tag } : {}),
              ...(since ? { since: since.toISOString() } : {}),
            },
          },
          started: (started) => {
            if (flags.output !== "json") {
              print(`Exporting ${started.kinds.join(", ")}...`);
            }
          },
        });
        this.exporter.report(print, flags.output, result);
      });
    },
  });
}
