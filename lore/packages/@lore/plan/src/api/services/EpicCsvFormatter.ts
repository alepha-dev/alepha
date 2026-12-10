/**
 * One epic as a line of the epics CSV of a project export (#Q4889).
 */
export interface EpicCsvRow {
  number: number;
  title: string;
  status: string;
  release: string;
  dependsOn: string;
  quests: number;
  questsCompleted: number;
  createdAt: string;
  updatedAt: string;
  startedAt: string;
  completedAt: string;
  description: string;
}

/**
 * Encode epic rows as CSV, by the quest CSV's rules (`QuestCsvFormatter`):
 * every value in double quotes (RFC 4180), an embedded `"` doubled,
 * newlines kept, and a cell a spreadsheet would read as a formula opened
 * with an apostrophe (doubled when it already opened on one).
 */
export class EpicCsvFormatter {
  readonly EPIC_CSV_HEADER: ReadonlyArray<keyof EpicCsvRow> = [
    "number",
    "title",
    "status",
    "release",
    "dependsOn",
    "quests",
    "questsCompleted",
    "createdAt",
    "updatedAt",
    "startedAt",
    "completedAt",
    "description",
  ];

  protected readonly formulaPrefix = /^['=+\-@\t\r]/;

  public format(rows: EpicCsvRow[]): string {
    let out = `${this.EPIC_CSV_HEADER.map((c) => this.escape(c)).join(",")}\n`;
    for (const row of rows) {
      out += `${this.EPIC_CSV_HEADER.map((col) =>
        this.escape(this.neutralize(String(row[col]))),
      ).join(",")}\n`;
    }
    return out;
  }

  protected neutralize(value: string): string {
    return this.formulaPrefix.test(value) ? `'${value}` : value;
  }

  protected escape(value: string): string {
    return `"${value.replace(/"/g, '""')}"`;
  }
}
