import { describe, it } from "vitest";

import { AiToolResultText } from "../services/AiToolResultText.ts";

describe("AiToolResultText", () => {
  const text = new AiToolResultText();

  const epics = (count: number) => ({
    total: count,
    items: Array.from({ length: count }, (_, index) => ({
      number: index + 1,
      title: `Epic ${index + 1}`,
      description: "A description that takes some room. ".repeat(10),
    })),
  });

  it("returns a result under the cap as it is", ({ expect }) => {
    expect(text.fit({ a: 1 }, 100)).toBe('{"a":1}');
    expect(text.fit("plain", 100)).toBe("plain");
  });

  it("shrinks a JSON result to valid JSON, dropping a list's last items, with a note", ({
    expect,
  }) => {
    const value = epics(100);
    const full = JSON.stringify(value).length;
    const out = text.fit(value, 8 * 1024);
    expect(out.length).toBeLessThanOrEqual(8 * 1024);
    const parsed = JSON.parse(out);
    expect(parsed.result.total).toBe(100);
    expect(parsed.result.items.length).toBeGreaterThan(5);
    expect(parsed.result.items.length).toBeLessThan(100);
    // The kept items are the first ones, whole.
    expect(parsed.result.items[0]).toEqual(value.items[0]);
    expect(parsed.truncated).toContain(
      `items: the first ${parsed.result.items.length} of 100 items kept`,
    );
    expect(parsed.truncated).toContain(`of ${full} characters`);
    expect(parsed.truncated).toContain("Ask for less");
  });

  it("parses a result that is JSON text, and shrinks it the same way", ({
    expect,
  }) => {
    const out = text.fit(JSON.stringify(epics(100)), 4 * 1024);
    expect(JSON.parse(out).result.items.length).toBeLessThan(100);
  });

  it("shortens a long text inside the JSON, never mid-structure", ({
    expect,
  }) => {
    const value = { id: 7, content: "x".repeat(20_000) };
    const out = text.fit(value, 2 * 1024);
    expect(out.length).toBeLessThanOrEqual(2 * 1024);
    const parsed = JSON.parse(out);
    expect(parsed.result.id).toBe(7);
    expect(parsed.result.content).toMatch(/…\[cut\]$/);
    expect(parsed.truncated).toContain("content: cut to");
  });

  it("answers valid JSON under the cap for every shape of a JSON result", ({
    expect,
  }) => {
    const shapes: Record<string, unknown> = {
      "sixty long fields": Object.fromEntries(
        Array.from({ length: 60 }, (_, i) => [`f${i}`, "y".repeat(5000)]),
      ),
      "forty lists of sixty": Object.fromEntries(
        Array.from({ length: 40 }, (_, i) => [
          `list${i}`,
          Array.from({ length: 60 }, (_, j) => ({
            id: j,
            name: `item ${j} of the list`,
          })),
        ]),
      ),
      "five thousand short fields": Object.fromEntries(
        Array.from({ length: 5000 }, (_, i) => [`key${i}`, `value ${i}`]),
      ),
      "a list of one wide object": [
        Object.fromEntries(
          Array.from({ length: 5000 }, (_, i) => [`key${i}`, `value ${i}`]),
        ),
      ],
    };
    for (const [name, value] of Object.entries(shapes)) {
      const out = text.fit(value, 32 * 1024);
      expect(out.length, name).toBeLessThanOrEqual(32 * 1024);
      expect(() => JSON.parse(out), name).not.toThrow();
      expect(JSON.parse(out).truncated, name).toContain("Ask for less");
    }
  });

  it("keeps as much of a text full of escapes as fits", ({ expect }) => {
    const value = { body: '"\n'.repeat(20_000) };
    const out = text.fit(value, 32 * 1024);
    expect(out.length).toBeLessThanOrEqual(32 * 1024);
    const parsed = JSON.parse(out);
    expect(parsed.result.body.length).toBeGreaterThan(8_000);
  });

  it("cuts text that is not JSON, with a note", ({ expect }) => {
    const out = text.fit("word ".repeat(1000), 600);
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out).toContain("[truncated: 600 of 5000 characters shown.");
  });
});
