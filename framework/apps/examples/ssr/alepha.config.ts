import { defineConfig } from "alepha/cli/config";
import { cloudflare, infra } from "alepha/cli/infra";

export default defineConfig({
  // Dev ports live in the 33xx band, which `playwright.port.ts` keeps strictly
  // DISJOINT from the 4300-4999 e2e band. The two used to be the same number,
  // and a running `yarn dev` was then adopted by the e2e suite. Every app
  // without a `dev.port` binds 5173.
  dev: { port: 3311 },
  plugins: [
    infra({
      environments: {
        production: cloudflare(),
      },
    }),
  ],
  build: {
    // ⚠️ A runtime, not a target. `--target=cloudflare` said "link for
    // workerd" and nothing else, and it could only ever name one slice, which
    // made a `node,workerd` build impossible to express. Declaring the slice
    // is what asks for the Cloudflare deploy config now.
    runtime: ["workerd"],
  },
  vite: {
    plugins: [
      {
        /**
         * Test plugin to ensure that 'perf_hooks' is not imported
         * in the server build. If it is, the build will fail
         * with an error message indicating where it was imported from.
         *
         * We do this to double-check that we build server as "workerd" so
         * the Postgres driver does not try to pull in "perf_hooks".
         */
        name: "debug-resolve",
        enforce: "pre", // Run before other plugins
        resolveId(id, importer) {
          const denyList = [
            "readline",
            "node:readline",
            "readline/promises",
            "node:readline/promises",
            "cluster",
            "node:cluster",
            "perf_hooks",
            "node:perf_hooks",
            "child_process",
            "node:child_process",
          ];

          if (denyList.includes(id)) {
            const who = denyList.find((moduleName) => moduleName === id);
            console.error(`\n⚠️  ${who} imported by: ${importer}\n`);
            console.log(
              "If you see this, it means project 'example-ssr' has a regression in its server build.",
            );
            process.exit(1);
          }
        },
      },
    ],
  },
});
