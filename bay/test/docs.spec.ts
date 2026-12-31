import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Alepha } from "alepha";

import { DocsCommand } from "../src/commands/DocsCommand.ts";
import { BayDocs } from "../src/core/BayDocs.ts";
import { BayDoctor } from "../src/core/BayDoctor.ts";

/**
 * `bay docs` and the pointers to it (#Q5268): Bay's guides read from the
 * package, and every `bay doctor` check and job refusal naming a page and a
 * section that exist.
 */
const SRC = join(import.meta.dir, "..", "src");
const BIN = join(SRC, "bin", "bay.ts");

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((it) => it.endsWith(".ts"))
    .map((it) => join(dir, it));

const bay = (...args: string[]) => {
  const proc = Bun.spawnSync([process.execPath, BIN, ...args], {
    env: { ...process.env, NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
};

describe("BayDocs", () => {
  const docs = new BayDocs();

  it("finds the guides beside the sources, by their name or their alepha.dev slug", () => {
    const pages = docs.pages();
    expect(pages.map((it) => it.slug)).toContain("lore-connector");
    expect(docs.page("lore-connector")?.title).toBe("Lore connector");
    expect(docs.page("guides-lore-connector")?.slug).toBe("lore-connector");
    expect(docs.page("nope")).toBeUndefined();
  });

  it("reads the guides handed to it when no folder holds them", () => {
    BayDocs.embedded = {
      "2-tutorials/1-start.md": "# Start\n",
      "1-guides/10-last.md": "# Last\n",
      "1-guides/2-first.md": "# First\n\n## Part\n\nText.\n",
      "README.md": "# Not a guide\n",
    };
    try {
      const held = new BayDocs();
      held.root = "/nonexistent";
      expect(held.pages().map((it) => it.siteSlug)).toEqual([
        "guides-first",
        "guides-last",
        "tutorials-start",
      ]);
      expect(held.resolve("first#part")?.text).toContain("Text.");
    } finally {
      BayDocs.embedded = undefined;
    }
  });

  it("cuts one section, down to the next heading as deep", () => {
    const found = docs.resolve("lore-connector#agents");
    expect(found?.text.startsWith("### Agents\n")).toBe(true);
    expect(found?.text).not.toContain("### Running a job");
    expect(docs.resolve("lore-connector#no-such-heading")).toBeUndefined();
    expect(docs.resolve("operating")?.text.startsWith("# Operating")).toBe(
      true,
    );
  });

  it("anchors a heading as alepha.dev does, and suggests the closest pages", () => {
    expect(BayDocs.anchor("Bay as a user")).toBe("bay-as-a-user");
    expect(BayDocs.anchor("The `bay-control` group, and you?")).toBe(
      "the-bay-control-group-and-you",
    );
    expect(docs.suggest("lore-conector")[0]?.slug).toBe("lore-connector");
  });
});

describe("the pointers to bay docs", () => {
  const docs = new BayDocs();

  it("every bay doctor check names a page and a section that exist", async () => {
    // Every module's checks, as the daemon and the CLI register them.
    const alepha = Alepha.create();
    for (const file of files(SRC).filter((it) =>
      it.endsWith("DoctorChecks.ts"),
    )) {
      for (const [name, value] of Object.entries(await import(file))) {
        if (name.endsWith("DoctorChecks")) alepha.inject(value as never);
      }
    }
    await alepha.start();
    const checks = alepha.inject(BayDoctor).list();
    expect(checks.length).toBeGreaterThan(10);
    for (const check of checks) {
      expect({ check: check.name, docs: check.docs }).toEqual({
        check: check.name,
        docs: expect.stringMatching(/^[a-z0-9-]+#[a-z0-9-]+$/),
      });
      expect({
        check: check.name,
        resolves: docs.resolve(check.docs) !== undefined,
      }).toEqual({ check: check.name, resolves: true });
    }
  });

  it("every refusal's see: line names a page and a section that exist", () => {
    const refs = new Set<string>();
    for (const file of files(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const call of text.matchAll(/seeDocs\(([^;]*?)\)[`;,]/gs)) {
        for (const ref of call[1]!.matchAll(/"([a-z0-9-]+#[a-z0-9-]+)"/g)) {
          refs.add(ref[1]!);
        }
      }
      for (const constant of text.matchAll(/_DOCS = "([^"]+)"/g)) {
        refs.add(constant[1]!);
      }
    }
    expect(refs.size).toBeGreaterThan(2);
    for (const ref of refs) {
      expect({ ref, resolves: docs.resolve(ref) !== undefined }).toEqual({
        ref,
        resolves: true,
      });
    }
  });

  it("a warning ends with its pointer, an ok line has none", async () => {
    const doctor = Alepha.create().inject(BayDoctor);
    doctor.register({
      name: "a",
      docs: "operating#checking-the-host",
      run: () => ({ status: "warn", detail: "something is off" }),
    });
    doctor.register({
      name: "b",
      docs: "operating#checking-the-host",
      run: () => ({ status: "ok", detail: "fine" }),
    });
    const report = await doctor.run();
    expect(report.checks[0]?.detail).toBe(
      "something is off; see: bay docs operating#checking-the-host",
    );
    expect(report.checks[1]).toEqual({
      name: "b",
      status: "ok",
      detail: "fine",
    });
  });
});

describe("bay docs", () => {
  it("prints the index, never the whole corpus", () => {
    const { code, out } = bay("docs");
    expect(code).toBe(0);
    expect(out).toContain("# Bay docs");
    expect(out).toContain("- lore-connector (Lore connector)");
    expect(out).not.toContain("### Agents");
  });

  it("prints one page, or one section of it", () => {
    const section = bay("docs", "lore-connector#agents");
    expect(section.code).toBe(0);
    expect(section.out.startsWith("### Agents")).toBe(true);
    expect(section.out).not.toContain("### Running a job");
    const page = bay("docs", "guides-installation");
    expect(page.out.startsWith("# Installation")).toBe(true);
  });

  it("names the closest pages, or the page's sections, and exits 1 on an unknown one", () => {
    const page = bay("docs", "lore-conector");
    expect(page.code).toBe(1);
    expect(page.out).toContain("Closest:");
    expect(page.out).toContain("- lore-connector (Lore connector)");
    const section = bay("docs", "lore-connector#agent");
    expect(section.code).toBe(1);
    expect(section.out).toContain("- lore-connector#agents (Agents)");
  });

  it("greps every page, with the section of each line, capped", () => {
    const one = bay("docs", "--grep", "memoryMax");
    expect(one.code).toBe(0);
    expect(one.out).toMatch(/^lore-connector#a-jobs-memory:\d+: /m);
    const many = bay("docs", "--grep", "the");
    const lines = many.out.trim().split("\n");
    expect(lines.length).toBe(DocsCommand.GREP_LIMIT + 2);
    expect(lines.at(-1)).toMatch(/^\.\.\. \d+ more lines/);
  });

  it("is in bay's help", () => {
    const { out, err } = bay("--help");
    expect(`${out}${err}`).toContain("docs");
  });
});
