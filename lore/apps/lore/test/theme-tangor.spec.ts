import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buttonVariants } from "@alepha/ui";
import { describe, expect, it } from "vitest";

/**
 * Tangor draws a solid primary button in ink instead of its accent (#Q6589),
 * by naming classes the kit's Button carries. A rename there would leave the
 * rule matching nothing, and the button blue, with no error anywhere.
 */
describe("the Tangor theme", () => {
  const css = readFileSync(
    join(import.meta.dirname, "../src/main.css"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  it("names only classes a solid primary button has", () => {
    const named = new Set(
      [...css.matchAll(/\.theme-tangor ([^{},]*group\/button[^{},]*)\{/g)]
        .flatMap((rule) => [...rule[1]!.matchAll(/\[class~="([^"]+)"\]/g)])
        .map((it) => it[1]!),
    );
    const classes = buttonVariants({
      variant: "solid",
      intent: "primary",
    }).split(/\s+/);

    expect([...named].sort()).toEqual([
      "bg-linear-to-b",
      "bg-primary",
      "group/button",
    ]);
    expect(classes).toEqual(expect.arrayContaining([...named]));
  });
});
