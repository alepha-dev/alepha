import { describe, it } from "vitest";

import { CredentialMask } from "./CredentialMask.ts";

/**
 * A credential hidden in every form a transcript writes it in (#Q5896).
 */
describe("CredentialMask", () => {
  const secret = 'pa"ss\\word&1234';
  const mask = new CredentialMask([secret]);

  it("hides the value as is, URL-encoded and JSON-escaped twice", ({
    expect,
  }) => {
    for (const text of [
      secret,
      encodeURIComponent(secret),
      JSON.stringify({ password: secret }),
      JSON.stringify({ text: JSON.stringify({ password: secret }) }),
    ]) {
      const hidden = mask.text(`before ${text} after`);
      expect(hidden).toContain("[hidden credential]");
      expect(hidden).not.toContain("word&1234");
      expect(hidden).not.toContain("word%261234");
    }
  });

  it("leaves a JSON line parseable", ({ expect }) => {
    const line = JSON.stringify({ text: JSON.stringify({ password: secret }) });
    const read = JSON.parse(mask.text(line)) as { text: string };
    expect(JSON.parse(read.text)).toEqual({ password: "[hidden credential]" });
  });

  it("hides a value begun at the end of a text still being written", ({
    expect,
  }) => {
    expect(mask.partial('key: pa"ss\\wo')).toBe("key: [hidden credential]");
    expect(mask.partial("key: pa")).toBe("key: pa");
    expect(mask.partial("nothing here")).toBe("nothing here");
    expect(mask.text('key: pa"ss\\wo')).toBe('key: pa"ss\\wo');
  });

  it("masks every string of a value, and nothing with no credential", ({
    expect,
  }) => {
    expect(mask.value({ a: [secret, 1], b: { c: `x${secret}` } })).toEqual({
      a: ["[hidden credential]", 1],
      b: { c: "x[hidden credential]" },
    });
    const none = new CredentialMask([]);
    expect(none.text(secret)).toBe(secret);
    expect(none.partial(secret)).toBe(secret);
  });
});
