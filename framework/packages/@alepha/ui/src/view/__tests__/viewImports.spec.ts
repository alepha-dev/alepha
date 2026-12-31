import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { describe, it } from "vitest";

/**
 * An MCP Apps view is one document, sent whole on each read: what
 * `@alepha/ui/view` reaches is what the view pays for. One component of the
 * list that starts importing the router brings the server with it, and
 * nothing else would say so.
 */
describe("@alepha/ui/view", () => {
  const src = join(import.meta.dirname, "../..");

  /**
   * Every bare specifier a file reaches at run time, with the file importing
   * it. A type-only import is erased, so it is not followed.
   */
  const reached = (entry: string): Map<string, string> => {
    const found = new Map<string, string>();
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      const code = readFileSync(file, "utf8");
      for (const [, names, specifier] of code.matchAll(
        /^(?:import|export)\s+(?!type\b)(?:([^;"]*?)\s+from\s+)?"([^"]+)"/gm,
      )) {
        const list = names?.match(/^\{([^}]*)\}$/)?.[1];
        const onlyTypes = list
          ?.split(",")
          .filter((it) => it.trim())
          .every((it) => it.trim().startsWith("type "));
        if (onlyTypes) continue;
        if (specifier.startsWith(".")) visit(join(dirname(file), specifier));
        else found.set(specifier, relative(src, file));
      }
    };
    visit(entry);
    return found;
  };

  it("reaches no module of alepha", ({ expect }) => {
    const specifiers = reached(join(src, "view/index.ts"));
    // The walk does follow the components.
    expect([...specifiers.keys()]).toContain("@base-ui/react/button");
    expect([...specifiers].filter(([it]) => /^alepha(\/|$)/.test(it))).toEqual(
      [],
    );
  });

  it("has a stylesheet with no font file and no class of its own accord", ({
    expect,
  }) => {
    const imports = ["view.css", "theme.css"]
      .map((file) => readFileSync(join(src, file), "utf8"))
      .join("\n")
      .match(/^@(?:import|source)[^;]*;/gm);
    expect(imports).toEqual([
      '@import "tailwindcss" source(none);',
      '@import "tw-animate-css";',
      '@import "./theme.css";',
    ]);
  });
});
