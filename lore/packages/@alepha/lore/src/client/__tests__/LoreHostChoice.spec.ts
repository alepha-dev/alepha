import { describe, it } from "vitest";

import { LoreHostChoice } from "../services/LoreHostChoice.ts";

/**
 * The order `LoreHostChoice.pick` chooses a new copy's host in (#Q4698):
 * the named slug, then the project's default deploy host, then the only
 * one lent, and a refusal among several with neither.
 */
describe("LoreHostChoice.pick", () => {
  const lent = [
    { id: "agents", slug: "nfo-server-1" },
    { id: "copies", slug: "cf-main", defaultDeployHost: true },
  ];

  it("takes the named slug over the default deploy host", ({ expect }) => {
    expect(LoreHostChoice.pick(lent, "nfo-server-1", "app/prod")).toEqual({
      id: "agents",
      slug: "nfo-server-1",
    });
  });

  it("takes the default deploy host when none is named among several", ({
    expect,
  }) => {
    expect(LoreHostChoice.pick(lent, undefined, "app/prod")).toEqual({
      id: "copies",
      slug: "cf-main",
    });
    expect(LoreHostChoice.pick(lent, "  ", "app/prod").id).toBe("copies");
  });

  it("takes the only host lent when there is no default", ({ expect }) => {
    expect(
      LoreHostChoice.pick([{ id: "a", slug: "a" }], undefined, "app/prod"),
    ).toEqual({ id: "a", slug: "a" });
  });

  it("refuses several with no default, naming the command that sets one", ({
    expect,
  }) => {
    const pick = () =>
      LoreHostChoice.pick(
        [
          { id: "a", slug: "a" },
          { id: "b", slug: "b", defaultDeployHost: false },
        ],
        undefined,
        "app/prod",
      );
    expect(pick).toThrow("Several hosts are lent to this project (a, b)");
    expect(pick).toThrow("lore host default-deploy <slug>");
  });

  it("still refuses a named slug that is not lent, default or not", ({
    expect,
  }) => {
    expect(() => LoreHostChoice.pick(lent, "elsewhere", "app/prod")).toThrow(
      "No host called 'elsewhere' is lent to this project",
    );
  });
});
