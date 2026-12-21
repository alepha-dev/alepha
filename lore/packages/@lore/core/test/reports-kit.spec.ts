import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { ReportsCsv } from "../src/web/app/services/ReportsCsv.ts";

/**
 * The behaviour of the kit that is logic rather than drawing (#Q2997).
 */
describe("ReportsCsv", () => {
  const csv = Alepha.create().inject(ReportsCsv);

  it("takes the union of the columns, so a sparse row keeps its place", ({
    expect,
  }) => {
    expect(csv.serialize([{ a: 1 }, { b: "two" }, { a: 3, b: "x" }])).toBe(
      "a,b\n1,\n,two\n3,x",
    );
  });

  it("quotes what a CSV needs quoted", ({ expect }) => {
    expect(csv.serialize([{ a: 'say "hi", ok' }])).toBe('a\n"say ""hi"", ok"');
  });

  it("defuses a title a spreadsheet would run, and leaves numbers alone", ({
    expect,
  }) => {
    expect(csv.serialize([{ title: "=HYPERLINK(1)", delta: -3 }])).toBe(
      "title,delta\n'=HYPERLINK(1),-3",
    );
  });
});
