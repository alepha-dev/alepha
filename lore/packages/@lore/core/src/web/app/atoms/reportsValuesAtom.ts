import { $atom, z } from "alepha";

/**
 * The values of the Reports filters whose options are what the report itself
 * found: the pages feedback came from, the prompts that ran (#Q5976).
 *
 * A tab's loader writes them with the report, through
 * `ReportsUrlQuery.offer`, and the bar reads them: asking for them apart would
 * read the same rows twice.
 */
export const reportsValuesAtom = $atom({
  name: "lor.reports.values",
  schema: z.record(
    z.text(),
    z.array(z.object({ value: z.text(), label: z.text() })),
  ),
  default: {},
});
