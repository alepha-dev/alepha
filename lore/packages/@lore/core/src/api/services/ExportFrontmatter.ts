/**
 * A value YAML frontmatter can hold in a project export (#E198).
 */
export type ExportFrontmatterValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<string | number>;

/**
 * The YAML frontmatter of a file in a project export (#E198).
 *
 * Every value is written as JSON, which YAML 1.2 reads as the same value:
 * a string is always double-quoted with JSON's escapes, so a title holding a
 * `:`, opening on `#`, or spanning lines reads back unchanged, and a list is
 * a flow sequence. A key whose value is `undefined` is left out; `null` is
 * written, for a field that exists and is empty.
 *
 * Pure: the writers of each kind (Plan's quests and epics, Remember's
 * folios) call it with rows already read.
 */
export class ExportFrontmatter {
  public write(fields: Record<string, ExportFrontmatterValue>): string {
    const lines = ["---"];
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      lines.push(`${key}: ${JSON.stringify(value)}`);
    }
    lines.push("---");
    return lines.join("\n");
  }
}
