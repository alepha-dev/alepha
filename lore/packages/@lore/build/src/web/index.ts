import { LoreCoreWeb } from "@lore/core/web";
import { $module } from "alepha";

import { BuildRouter } from "./app/BuildRouter.ts";
import { BuildI18n } from "./app/services/BuildI18n.ts";
import { BuildShell } from "./app/shell/BuildShell.ts";
import type buildEn from "./locales/en.ts";

/**
 * The browser-safe half of `@lore/build`, Lore's fourth pillar (#E162, #E219):
 * the code browser routes and Build's sidebar entry.
 *
 * Registered by BOTH entries, `main.server.ts` and `main.browser.ts`: the
 * server renders and the browser hydrates from the same page registry, so a
 * page known to one side only renders on the server and 404s after hydration.
 *
 * It imports another package's `./api` or `./mcp` as `import type` only:
 * a runtime import would bundle that package's server into the browser.
 *
 * @module
 */
export const LoreBuildWeb = $module({
  name: "lore.build.web",
  imports: [LoreCoreWeb],
  register(alepha) {
    alepha.inject(BuildI18n);
    alepha.with(BuildRouter);
    alepha.inject(BuildShell);
  },
});

export { BuildI18n } from "./app/services/BuildI18n.ts";
export { BuildRouter } from "./app/BuildRouter.ts";
export { BuildShell } from "./app/shell/BuildShell.ts";
/*
 * What a page outside Code draws a repository's files with (#E257), as a bot
 * session's pane does.
 */
export { codeHref } from "./app/components/project/code/codeHref.ts";
export { default as CodePatch } from "./app/components/project/code/diff/CodePatch.tsx";
export type { DiffFile as CodePatchFile } from "./app/components/project/code/diff/diffFiles.ts";
export { default as FileIcon } from "./app/components/project/code/icons/FileIcon.tsx";
export { default as CodeDelta } from "./app/components/project/code/parts/CodeDelta.tsx";
export { default as CodeIconButton } from "./app/components/project/code/parts/CodeIconButton.tsx";
export { codeQuote } from "./app/components/project/code/viewer/codeQuote.ts";
export { default as CodeViewer } from "./app/components/project/code/viewer/CodeViewer.tsx";
export { useCodeBlame } from "./app/components/project/code/viewer/useCodeBlame.ts";

/**
 * Build's router in the app's router registry (#Q3187).
 */
declare module "alepha/react/router" {
  interface Routers {
    loreBuild: BuildRouter;
  }
}

declare module "alepha/react/i18n" {
  interface Dictionaries {
    loreBuild: typeof buildEn;
  }
}
