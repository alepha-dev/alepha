import { describe, it } from "vitest";

import { NpmDocumentReader } from "../src/api/services/NpmDocumentReader.ts";

/**
 * A document with what can mislead a reader that only follows quotes and
 * brackets.
 */
const DOCUMENT = {
  _id: "ui",
  readme: '# ui\n\n"versions": {"9.9.9": {}} \\" } ] , : é 🚀',
  "dist-tags": { latest: "1.1.0", "\\next,": "2.0.0-rc.1" },
  maintainers: [{ name: "a" }, ["versions", { time: {} }]],
  versions: {
    "1.0.0": {
      name: "ui",
      versions: { "8.8.8": 1 },
      list: [1, { "a,b": "}" }],
      time: "now",
    },
    "1.1.0": {},
    "2.0.0-rc.1": "text",
  },
  time: {
    created: "2026-01-01T00:00:00.000Z",
    "1.0.0": "2026-01-02T00:00:00.000Z",
    "1.1.0": "2026-01-03T00:00:00.000Z",
  },
  empty: {},
  repository: { type: "git", url: "git+https://github.com/acme/ui.git#é" },
  users: null,
};

const KEPT = {
  "dist-tags": DOCUMENT["dist-tags"],
  versions: { "1.0.0": 0, "1.1.0": 0, "2.0.0-rc.1": 0 },
  time: DOCUMENT.time,
  repository: DOCUMENT.repository,
};

const read = (text: string, size = text.length * 4 + 1) => {
  const bytes = new TextEncoder().encode(text);
  const reader = new NpmDocumentReader();
  for (let at = 0; at < bytes.length; at += size) {
    reader.push(bytes.subarray(at, at + size));
  }
  return reader.finish();
};

describe("NpmDocumentReader (#Q6658)", () => {
  it("keeps the same members wherever the document is cut", ({ expect }) => {
    for (const text of [
      JSON.stringify(DOCUMENT),
      JSON.stringify(DOCUMENT, null, 2),
    ]) {
      for (const size of [1, 2, 3, 7, 64, 100_000]) {
        expect(read(text, size), `${size} bytes`).toEqual(KEPT);
      }
    }
  });

  it("reads a document without versions, or whose members are not objects", ({
    expect,
  }) => {
    expect(read("{}")).toEqual({});
    expect(read('{"versions":{}}')).toEqual({ versions: {} });
    expect(read('{"versions":[{"a":1},2],"time":null}')).toEqual({
      versions: null,
      time: null,
    });
    expect(read('{"a":1,"repository":"acme/ui"}')).toEqual({
      repository: "acme/ui",
    });
  });

  it("refuses what is cut short, or is no document", ({ expect }) => {
    for (const text of [
      "",
      " ",
      "{",
      "[]",
      '"{}"',
      "null",
      "{}}",
      "{}{}",
      '{"readme":"never closed}',
      JSON.stringify(DOCUMENT).slice(0, -1),
    ]) {
      expect(() => read(text), text).toThrow("not a document");
    }
    expect(() => read('{"time":{"1.0.0":}}')).toThrow();
  });

  it("refuses to keep more than its limit", ({ expect }) => {
    const long = "x".repeat(NpmDocumentReader.MAX_KEPT_BYTES);
    expect(() => read(JSON.stringify({ time: { a: long } }))).toThrow(
      "too large",
    );
    expect(read(JSON.stringify({ readme: long }))).toEqual({});
  });
});
