import type { InfraProvider } from "../schemas/infraProviderSchema.ts";
import type { Toolchain } from "../schemas/toolchainSchema.ts";

/**
 * Template for alepha.config.ts with documented options.
 *
 * Without an infra choice, the `plugins` array stays commented.
 * Uncommenting the `infra` entry opts in.
 */
export const alephaConfigTs = (
  opts: { infra?: InfraProvider; toolchain?: Toolchain } = {},
) => {
  const lore = opts.infra === "lore";
  const imports = lore
    ? `import { lore } from "@alepha/lore/cli";
import { infra } from "alepha/cli/infra";`
    : `${opts.infra ? "" : "// "}import { cloudflare, infra } from "alepha/cli/infra";`;
  return `import { defineConfig } from "alepha/cli/config";
${imports}

export default defineConfig({
  //
  // entry: {
  //   server: "src/main.server.ts",
  //   browser: "src/main.browser.ts",
  //   style: "src/main.css",
  // },
  //
  // What lints, formats, type checks and tests the app: "node" (oxlint, oxfmt
  // and Vitest, the default) or "bun" (Bun's own tools). \`alepha\` installs
  // them either way. It does not change what the app runs on: see \`build\`.
  //
  ${opts.toolchain ? "" : "// "}toolchain: "${opts.toolchain ?? "bun"}",
  //
  // \`alepha build\` produces dist/ with a manifest and runtime slices.
  // Node is the default. Declare more than one to ship the same app to
  // multiple runtimes; the first is primary.
  //
  // build: {
  //   runtime: ["node", "workerd"], // or "bun"; ["static"] for a static site
  // },
  //
  // \`alepha build --runtime workerd\` writes the Worker config without
  // cloud credentials. \`alepha pack\` archives dist/, \`alepha compile\`
  // creates a Bun binary, and \`alepha image\` builds a container image.
  // Run lint, typecheck, tests and migration checks locally; build and
  // integration checks separately before deploying, with CI as the gate.
  //
  // Build metadata (version, commit, build date, runtime) is resolved for you
  // and served on \`GET /version\`, readable anywhere as \`alepha.meta\`. The
  // version comes from git: the release tag on the built commit, or the last
  // one and the distance past it (\`1.2.0-4-gabc1234\`), or "latest" with no
  // tag at all. Declare one yourself only if that is not the answer you want:
  //
  // meta: { version: "1.2.0" },
  //
  // The database dialects the app keeps migrations for, one folder each
  // under migrations/. An app that only ever runs one database lists that
  // one, and \`alepha db\` stops generating the other's.
  db: { dialects: ["sqlite", "postgres"] },
  //
  // \`alepha deploy\` targets the configured default (production unless
  // overridden): authenticate, provision, build, migrate, deploy, secrets.
  // Cloudflare can open its login flow automatically. Init does not log in.
  // Resources come from the app's declarations; no wrangler.toml to maintain.
${
  lore
    ? `  // Deployed through Lore: \`alepha deploy\` builds what the copy's host
  // runs, pushes it, seals the local secrets into the copy and deploys. The
  // host is chosen in Lore, never here, and the project is the one
  // package.json's name says, or lore.json's.
  plugins: [
    infra({
      environments: {
        production: lore(),
      },
    }),
  ],`
    : opts.infra
      ? `  plugins: [
    infra({
      environments: {
        production: cloudflare(),
      },
    }),
  ],`
      : `  // plugins: [
  //   infra({
  //     environments: {
  //       production: cloudflare({ domain: "myapp.com" }),
  //       preview: cloudflare(), // workers.dev subdomain
  //     },
  //   }),
  // ],`
}
});
`;
};
