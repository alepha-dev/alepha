import { describe, expect, it } from "vitest";

import { FILE_GLYPHS } from "./fileGlyphs.tsx";
import { FILE_KINDS, fileKindOf } from "./fileKind.ts";

describe("fileKindOf", () => {
  it.each([
    ["src/main.ts", "ts"],
    ["src/App.tsx", "tsx"],
    ["src/App.spec.tsx", "test"],
    ["src/parser.test.ts", "test"],
    ["package.json", "package"],
    ["web/package.json", "package"],
    ["tsconfig.json", "tsconfig"],
    ["data/list.json", "json"],
    ["README.md", "readme"],
    ["AGENTS.md", "agents"],
    ["docs/intro.md", "md"],
    ["yarn.lock", "lock"],
    ["bun.lock", "lock"],
    ["package-lock.json", "lock"],
    [".env.example", "env"],
    [".gitignore", "git"],
    ["Dockerfile", "docker"],
    ["alepha.config.ts", "alepha"],
    ["vite.config.ts", "config"],
    ["migrations/0001_init.sql", "sql"],
    ["public/logo.SVG", "svg"],
    ["LICENSE", "license"],
    ["Makefile", "text"],
    ["notes.unknown", "text"],
    [".dotfile", "text"],
  ])("%s is %s", (path, kind) => {
    expect(fileKindOf(path)).toBe(kind);
  });

  it("draws every kind", () => {
    expect(Object.keys(FILE_GLYPHS).sort()).toEqual([...FILE_KINDS].sort());
  });

  it("never takes an object's own property for an extension", () => {
    expect(fileKindOf("a.constructor")).toBe("text");
  });
});
