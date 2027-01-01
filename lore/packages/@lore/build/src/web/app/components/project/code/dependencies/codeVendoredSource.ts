import type { CodeVendoredSource } from "../../../../../../api/schemas/codeVendoredSourceSchema.ts";

/**
 * What the list, its details and a quest call the source a repository
 * vendors: `Alepha`, or `<owner>/<name>`. `.vendor` when its file names an
 * address Lore does not read.
 */
export const codeVendoredName = (it: CodeVendoredSource): string => {
  const slug = it.remote?.replace("https://github.com/", "");
  return slug?.toLowerCase() === "alepha-dev/alepha"
    ? "Alepha"
    : (slug ?? ".vendor");
};

/**
 * The release a commit is, or its first characters.
 */
export const codeVendoredPoint = (
  it: NonNullable<CodeVendoredSource["current"]>,
): string => it.version ?? it.commit.slice(0, 7);

export const isVendoredBehind = (it: CodeVendoredSource | undefined): boolean =>
  it?.update === "range" || it?.update === "latest";
