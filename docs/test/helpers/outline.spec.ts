import { describe, expect, it } from "vitest";

import { outlineEntries } from "../../src/helpers/outline.ts";

describe("outlineEntries", () => {
  it("reads the generator's heading anchors, in order, with their level", () => {
    const html = `
<div id="setup" data-depth="2" data-heading="Setup" data-outline="Setup" style="position: relative; top: -16px"></div>
<h2 class="doc-heading"><a href="#setup" class="heading-anchor">#</a>Setup</h2>
<p id="note">Not a heading.</p>
<div id="install" data-depth="3" data-heading="Install" data-outline="Install" data-outline-level="2"></div>
<h3 class="doc-heading">Install</h3>`;

    expect(outlineEntries(html)).toEqual([
      { id: "setup", label: "Setup", level: 1 },
      { id: "install", label: "Install", level: 2 },
    ]);
  });

  it("decodes the entities of a label, as the DOM would", () => {
    const html = `<div id="a-b" data-outline="&quot;A&quot; &amp; &lt;B&gt;"></div>`;

    expect(outlineEntries(html)).toEqual([
      { id: "a-b", label: '"A" & <B>', level: 1 },
    ]);
  });

  it("reads a label holding a `>`, which the generator leaves unescaped", () => {
    const html = `<div id="link-component" data-depth="3" data-heading="<Link> component" data-outline="<Link> component" data-outline-level="2"></div>`;

    expect(outlineEntries(html)).toEqual([
      { id: "link-component", label: "<Link> component", level: 2 },
    ]);
  });

  it("falls back to the id for an empty label, and returns nothing for a page without headings", () => {
    expect(outlineEntries(`<div id="x" data-outline=""></div>`)).toEqual([
      { id: "x", label: "x", level: 1 },
    ]);
    expect(outlineEntries("<p>Plain text.</p>")).toEqual([]);
  });
});
