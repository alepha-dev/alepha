import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * The manifest is the public API of a package, and it is the one part of it
 * that no test would otherwise touch.
 *
 * This package carries two halves that are used by entirely different hosts:
 * `./sigil` is imported by a browser app, `./cli` by a CI runner. The shapes
 * below are what keeps one from paying for the other, and every one of them
 * fails silently rather than loudly when it drifts, which is why they are
 * asserted here rather than left to review.
 */
describe("@alepha/lore packaging", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );

  it("is named @alepha/lore", () => {
    expect(manifest.name).toBe("@alepha/lore");
  });

  it("exports ./sigil behind a browser condition", () => {
    const sigil = manifest.exports["./sigil"];

    expect(sigil).toBeDefined();
    expect(sigil.browser).toBeDefined();
    expect(sigil.types).toBeDefined();
  });

  /**
   * Persona sign-in (#E186): the route on the server, the shared schemas
   * alone in a browser, published from dist like `./sigil`.
   */
  it("exports ./personas behind a browser condition, published from dist", () => {
    const personas = manifest.exports["./personas"];
    expect(personas.browser).toBeDefined();
    expect(personas.types).toBeDefined();
    const published = manifest.publishConfig.exports["./personas"];
    expect(published.types).toMatch(/^\.\/dist\//);
    expect(published.browser).toMatch(
      /^\.\/dist\/personas\/index\.browser\.js$/,
    );
  });

  /**
   * The login page cards (#Q4600) are the one part that imports `@alepha/ui`:
   * a subpath of their own, `@alepha/ui` an optional peer, so an app that
   * only reports through the sigil installs nothing more.
   */
  it("exports ./personas/cards, with @alepha/ui an optional peer", () => {
    const cards = manifest.exports["./personas/cards"];
    expect(cards.browser).toBeDefined();
    expect(manifest.publishConfig.exports["./personas/cards"].types).toMatch(
      /^\.\/dist\/personas\/cards\//,
    );
    expect(manifest.peerDependencies["@alepha/ui"]).toBeDefined();
    expect(manifest.peerDependenciesMeta["@alepha/ui"].optional).toBe(true);
  });

  /**
   * The `loginAs` fixture (#Q4602) is a subpath of its own: the reporter's
   * module imports `@playwright/test` for its types alone.
   */
  it("exports ./playwright/fixtures beside the reporter, published from dist", () => {
    expect(manifest.exports["./playwright/fixtures"].types).toBeDefined();
    expect(
      manifest.publishConfig.exports["./playwright/fixtures"].types,
    ).toMatch(/^\.\/dist\/playwright\/fixtures\//);
  });

  it("resolves ./personas through the exports map", async () => {
    const personas = await import("@alepha/lore/personas");
    expect(personas.AlephaLorePersonas).toBeDefined();
    expect(personas.PersonaTicketCodec).toBeDefined();
  });

  /**
   * A bundler that resolves `./cli` has wandered somewhere it does not belong.
   * With no `browser` condition it fails loudly on the first `node:` import
   * rather than being handed a stub that returns undefined at runtime.
   */
  it("exports ./cli with no browser condition", () => {
    const cli = manifest.exports["./cli"];

    expect(cli).toBeDefined();
    expect(cli.browser).toBeUndefined();
  });

  it("resolves ./cli through the exports map", async () => {
    const cli = await import("@alepha/lore/cli");

    expect(cli.AlephaLoreCli).toBeDefined();
  });

  it("publishes both subpaths from dist", () => {
    const published = manifest.publishConfig.exports;

    expect(published["./sigil"].types).toMatch(/^\.\/dist\//);
    expect(published["./cli"].types).toMatch(/^\.\/dist\//);
    expect(published["./cli"].browser).toBeUndefined();
  });

  /**
   * A CI runner installing this package for `./cli` alone must not be told it
   * needs React.
   */
  it("marks react and react-dom as optional peers", () => {
    expect(manifest.peerDependencies.react).toBeDefined();
    expect(manifest.peerDependenciesMeta.react.optional).toBe(true);
    expect(manifest.peerDependenciesMeta["react-dom"].optional).toBe(true);
  });

  /**
   * No runtime dependency at all: `alepha` is an optional peer, and the bin
   * carries its own (#Q2579).
   *
   * The reporter, the client and the `lore()` adapter run inside a host app
   * and must use the host's `alepha`, never a second copy, so they take it as
   * a peer. The `lore` bin has no host: `npm i -g "@alepha/lore"` installs
   * into a directory with nothing else in it, and npm, Yarn and pnpm answer a
   * peer differently there. So its build inlines `alepha` and imports nothing
   * but `node:` builtins, which `scripts/check-bin.ts` refuses to let slip.
   *
   * That is also what lets every consumer take this package from npm whatever
   * `alepha` it runs, a vendored one included: the bin never reads it.
   */
  it("has no runtime dependency", () => {
    expect(manifest.dependencies).toBeUndefined();
  });

  /**
   * A floor, not a caret: on a 0.x line a caret pins the minor, so every
   * Alepha minor made Yarn warn YN0060 on hosts that were fine (00bdd722).
   * Optional, so a global install of the bin is never asked for it.
   */
  it("takes alepha as an optional peer, by a floor", () => {
    expect(manifest.peerDependencies.alepha).toMatch(/^>=/);
    expect(manifest.peerDependenciesMeta.alepha.optional).toBe(true);
  });

  it("inlines alepha into the bin build only", () => {
    const config = readFileSync(
      new URL("../../tsdown.config.ts", import.meta.url),
      "utf8",
    );

    expect(config).toContain("alwaysBundle: [/^alepha(\\/|$)/");
    expect(config.match(/alwaysBundle/g)).toHaveLength(1);
  });

  /**
   * `./cli` types itself against Lore's controllers, type-only, through the
   * `./api` barrel of the `@lore/*` package that owns each one (#E75). The
   * app (`lore`) holds no controller any more, so the CLI names it nowhere.
   *
   * Each package is an OPTIONAL peer, not a devDependency. A `workspace:*`
   * devDependency made the package uninstallable anywhere there is no Lore
   * workspace: a project vendoring it failed `yarn install` before running
   * anything. An optional peer still says the relationship out loud, the
   * monorepo satisfies it through its workspace link, and a consumer without
   * Lore is never asked for it.
   */
  it("type-imports Lore's controllers through each package's ./api", () => {
    const core = JSON.parse(
      readFileSync(
        new URL("../../../../@lore/core/package.json", import.meta.url),
        "utf8",
      ),
    );

    for (const pkg of [
      "@lore/core",
      "@lore/plan",
      "@lore/remember",
      "@lore/build",
      "@lore/ship",
    ]) {
      expect(manifest.peerDependencies[pkg]).toBe("*");
      expect(manifest.peerDependenciesMeta[pkg]).toEqual({ optional: true });
    }
    expect(manifest.devDependencies.lore).toBeUndefined();
    expect(manifest.peerDependencies.lore).toBeUndefined();
    expect(core.private).toBe(true);
    expect(core.exports["./api"]).toBe("./src/api/index.ts");
  });
});
