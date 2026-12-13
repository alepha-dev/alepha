import { describe, it } from "vitest";

import { LoreTargetChoice } from "../services/LoreTargetChoice.ts";

/**
 * Which machine a new copy deploys to (#Q3144): the named slug, else the only
 * one lent, nothing when none is lent (the caller takes the project's deploy
 * account), and a refusal among several.
 */
describe("LoreTargetChoice.pick", () => {
  const lent = [
    { id: "agents", slug: "acme-server-1" },
    { id: "copies", slug: "acme-server-2" },
  ];

  it("takes the named slug among several", ({ expect }) => {
    expect(LoreTargetChoice.pick(lent, "acme-server-2", "app/prod")).toEqual({
      id: "copies",
      slug: "acme-server-2",
    });
    expect(LoreTargetChoice.pick(lent, " acme-server-1 ", "app/prod")?.id).toBe(
      "agents",
    );
  });

  it("takes the only machine lent when none is named", ({ expect }) => {
    const only = [{ id: "a", slug: "a" }];

    expect(LoreTargetChoice.pick(only, undefined, "app/prod")).toEqual({
      id: "a",
      slug: "a",
    });
    // An empty or blank name is unnamed, not a name.
    expect(LoreTargetChoice.pick(only, "  ", "app/prod")?.id).toBe("a");
  });

  it("answers nothing when none is lent and none is named", ({ expect }) => {
    expect(LoreTargetChoice.pick([], undefined, "app/prod")).toBeUndefined();
  });

  it("refuses several with none named, naming them and how to choose", ({
    expect,
  }) => {
    const pick = () => LoreTargetChoice.pick(lent, undefined, "app/prod");

    expect(pick).toThrow(
      "Several machines are lent to this project (acme-server-1, acme-server-2), so app/prod needs one chosen.",
    );
    expect(pick).toThrow(
      "lore apps instance create --app <app> --env <env> --machine <slug>",
    );
  });

  it("refuses a slug two lending projects both use", ({ expect }) => {
    expect(() =>
      LoreTargetChoice.pick(
        [
          { id: "a", slug: "bay" },
          { id: "b", slug: "bay" },
        ],
        "bay",
        "app/prod",
      ),
    ).toThrow("Two machines called 'bay' are lent to this project.");
  });

  it("refuses a named slug that is not lent, naming the lent ones", ({
    expect,
  }) => {
    expect(() => LoreTargetChoice.pick(lent, "elsewhere", "app/prod")).toThrow(
      "No machine called 'elsewhere' is lent to this project. Lent here: acme-server-1, acme-server-2.",
    );
    expect(() => LoreTargetChoice.pick([], "elsewhere", "app/prod")).toThrow(
      "No machine called 'elsewhere' is lent to this project. None is lent here.",
    );
  });

  it("says how to get somewhere to deploy when there is nowhere", ({
    expect,
  }) => {
    const refusal = LoreTargetChoice.nowhere("app/prod").message;

    expect(refusal).toContain(
      "No machine is lent to this project and no account deploys here, so app/prod would have nowhere to deploy.",
    );
    expect(refusal).toContain("lore machine provision");
    expect(refusal).toContain("lore machine create");
  });
});
