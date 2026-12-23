import { $atom, z } from "alepha";

/**
 * Schema for the SSR manifest atom.
 */
export const ssrManifestAtomSchema = z.object({
  /**
   * The precomputed preload table.
   *
   * `files` is the deduplicated href list, with the asset base already
   * applied; everything else indexes into it. `keys` maps a page's preload
   * key to its module's full static closure, and `entry` carries the entry
   * point's script, stylesheets and own graph.
   *
   * Resolved by the build, because nothing in it depends on the request: the
   * head fragment of a route is a build-time constant. The client manifest it
   * is computed from used to be embedded here instead, 106 KB of it, so the
   * server could walk the same graph again on every request.
   */
  preload: z
    .object({
      files: z.array(z.string()),
      keys: z.record(z.string(), z.array(z.number())),
      entry: z
        .object({
          js: z.number().optional(),
          css: z.array(z.number()),
          graph: z.array(z.number()),
        })
        .optional(),
      /**
       * Subresource Integrity of each file, parallel to `files`: a
       * `sha384-<base64>` for every emitted JS and CSS file, `""` for any
       * other. Computed by `alepha build` from the bytes it wrote.
       *
       * Covers what has a tag in a document: the entry script, the
       * stylesheets, and every `modulepreload` the server writes (the
       * entry's graph and the first page's). A chunk loaded later by an
       * `import()` (a client navigation, a lazy component) carries no tag and
       * is not integrity-checked: `script-src 'self'` is what authorises it.
       * No import map with an `integrity` section is built.
       */
      integrity: z.array(z.string()).optional(),
    })
    .optional(),

  /**
   * Dev mode head content.
   * Contains pre-transformed scripts injected by Vite and plugins (React, etc.).
   * Only set in dev mode via ViteDevServerProvider.
   */
  devHead: z.string().optional(),

  /**
   * Auto-detected favicon path and MIME type.
   * Format: "type:path" (e.g., "image/svg+xml:/favicon.svg").
   * Set at build/dev time by scanning the public directory.
   */
  favicon: z.string().optional(),

  /**
   * Answer every page with the app's document and an empty root, as an app
   * shell does, instead of rendering it: the session of a native app lives in
   * the WebView, where a server render cannot see it. Only set in dev mode,
   * by `alepha capacitor dev`.
   */
  shell: z.object({ viewport: z.string().optional() }).optional(),
});

/**
 * Type for the SSR manifest schema.
 */
export type SsrManifestAtomSchema = typeof ssrManifestAtomSchema;

/**
 * SSR Manifest atom containing all manifest data for SSR module preloading.
 *
 * This atom is populated at build time by embedding manifest data into the
 * generated index.js. This approach is optimal for serverless deployments
 * as it eliminates filesystem reads at runtime.
 */
export const ssrManifestAtom = $atom({
  name: "alepha.react.ssr.manifest",
  description: "SSR manifest for module preloading",
  schema: ssrManifestAtomSchema,
  default: {},
  serverOnly: true,
});
