import {
  type Alepha,
  AlephaError,
  type AlephaMeta,
  type AppSurface,
} from "alepha";
import type { RunnerMethod } from "alepha/command";

import type { BuildOptions } from "../atoms/buildOptions.ts";
import type { AppEntry } from "../providers/AppEntryProvider.ts";
import type { BuildManifest } from "../schemas/buildManifest.ts";

export interface BuildTaskContext {
  /**
   * The user's app Alepha container (NOT the CLI container).
   * Used for metadata extraction (pages, primitives, store, etc.).
   */
  alepha: Alepha;

  /**
   * Resolved build options: the project's, with the request's overrides on
   * top, as `BuildPipeline.resolveOptions` returns them. `stats`, `runtime`
   * and `runtimes` are resolved values.
   */
  options: BuildOptions;

  /**
   * The environment this build reads, when the caller supplies one.
   *
   * ⚠️ **Present means it is the WHOLE answer**, never a bag merged over
   * `process.env`. That is what makes it explicit: a deploy's values cannot be
   * topped up from whatever the host happens to have exported, so a missing
   * `DATABASE_URL` is a missing binding rather than the operator's own.
   *
   * It exists because `CloudflareAdapter.runBuildInProcess` used to SET these
   * on `process.env` for the duration of the call and restore them after. In a
   * CLI that is fine; in Lore's Worker two deploys share an isolate, and the
   * second call's save captures the first call's values - so the first deploy
   * finishes by restoring the second's variables and the second builds against
   * whatever was left. Nothing about that failure looks like a race.
   */
  env?: Record<string, string | undefined>;

  /**
   * CLI runner for progress logging.
   * Tasks call this when they have work to show.
   * Tasks decide IF and WHEN to call run, e.g. skip entirely if nothing to do.
   */
  run: RunnerMethod;

  /**
   * Project root directory.
   */
  root: string;

  /**
   * Application entry points resolved by AppEntryProvider.
   */
  entry: AppEntry;

  /**
   * Whether the app has a client-side bundle (React).
   */
  hasClient: boolean;

  /**
   * What this build is: version, commit, date, runtime.
   *
   * Resolved ONCE, here, and handed to every task that bakes it. The server
   * bundle and the client bundle must carry the identical record - two
   * resolutions could disagree about the build date alone, and a browser
   * reporting a different build from its own server is worse than reporting
   * none.
   *
   * Absent in prebuilt mode and on the deploy-side config paths, where no
   * bundle is produced: there is no build to describe, and the bundle tasks
   * that would bake it return early anyway.
   */
  meta?: AlephaMeta;

  /**
   * Build-time snapshot of primitive data, read from
   * `dist/manifest.json`. Populated only in `--prebuilt` mode when a
   * previous build's manifest is present: it lets BuildCloudflareTask
   * regenerate `wrangler.jsonc` without re-booting the workspace.
   * `null` when introspection (`ctx.alepha`) is the source of truth.
   */
  manifest: BuildManifest | null;

  /**
   * The build list (#Q3401): computed from the loaded app before any task
   * runs, or read from `manifest.surface` on a prebuilt deploy. Absent when
   * neither has one.
   */
  surface?: AppSurface;

  /**
   * The MCP Apps views `BuildMcpViewsTask` built, each one HTML document,
   * keyed by the view's source file. `BuildServerTask` embeds them in place
   * of each `view` import. Absent when the app has no view.
   */
  mcpViews?: Map<string, string>;

  /**
   * The TypeScript `importScripts` entries of `$serviceWorker` that
   * `BuildServiceWorkerScriptsTask` bundled, each mapped to its file in
   * `dist/public` (`asset.<hash>.js`). `BuildServerTask` bakes it into the
   * server bundle. Absent when there is none.
   */
  serviceWorkerScripts?: Record<string, string>;

  /**
   * Constants the caller adds to the client bundle's Vite `define`, already
   * encoded as source text. Absent for `alepha build`, whose client bundle
   * then carries exactly what it always did.
   */
  define?: Record<string, string>;

  flags?: {
    /**
     * Skip the slow build steps (Vite client + Vite server + asset
     * compression). Only runs the deploy-config generation
     * (wrangler.jsonc, etc.), useful when the caller already has a
     * built `dist/` and just needs the wrangler config refreshed for
     * per-deploy overrides.
     */
    prebuilt?: boolean;
    /**
     * An app shell: a static build reduced to what a WebView loads. No page is
     * rendered (so no loader runs), and nothing a static host reads is written:
     * no compressed sidecars, `_headers`, `CNAME`, `200.html` or `404.html`.
     */
    shell?: boolean;
    /**
     * The viewport an app shell's document declares, over the app's own
     * (`$head({ viewport })`, else the default). A native shell sets
     * `viewport-fit=cover`, which a website must not.
     */
    shellViewport?: string;
  };
}

/**
 * Abstract base class for build pipeline tasks.
 *
 * Each task encapsulates a step in the build pipeline.
 * Tasks control their own progress reporting via ctx.run.
 */
export abstract class BuildTask {
  abstract run(ctx: BuildTaskContext): Promise<void>;
  /**
   * One environment value, from the context when it carries one.
   *
   * ⚠️ **`ctx.env` is all-or-nothing.** When it is present it is the whole
   * environment for this build, with no fall-through to `process.env`, so a
   * caller that supplies a bag cannot accidentally inherit the host's
   * `DATABASE_URL` for a resource it never provisioned. When it is absent the
   * ambient environment answers, which is what `alepha build` on a laptop
   * wants.
   *
   * `typeof process` is guarded because this task runs inside a Cloudflare
   * Worker during a Lore deploy, where the global may not exist at all.
   */
  protected envOf(ctx: BuildTaskContext, key: string): string | undefined {
    if (ctx.env) {
      return ctx.env[key];
    }
    return typeof process === "undefined" ? undefined : process.env[key];
  }

  /**
   * `TRACING_SAMPLE_RATIO` from the build's environment, as a number from 0
   * to 1, or `undefined` when unset. It opts a Worker into Cloudflare traces;
   * the manifest records it, so a prebuilt deploy keeps the decision.
   *
   * @throws AlephaError when it is set to anything else.
   */
  protected tracingSampleRatioOf(ctx: BuildTaskContext): number | undefined {
    const raw = this.envOf(ctx, "TRACING_SAMPLE_RATIO");
    if (raw === undefined || raw.trim() === "") {
      return undefined;
    }
    const ratio = Number(raw);
    if (!(ratio >= 0 && ratio <= 1)) {
      throw new AlephaError(
        `TRACING_SAMPLE_RATIO must be a number from 0 to 1, got '${raw}'.`,
      );
    }
    return ratio;
  }
}
