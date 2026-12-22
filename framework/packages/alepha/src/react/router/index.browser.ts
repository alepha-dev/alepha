import { $module } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaReact } from "alepha/react";
import { AlephaReactHead } from "alepha/react/head";
import { AlephaServer } from "alepha/server";
import { AlephaServerLinks } from "alepha/server/links";

import { $page } from "./primitives/$page.ts";
import { ReactBrowserProvider } from "./providers/ReactBrowserProvider.ts";
import { ReactBrowserRendererProvider } from "./providers/ReactBrowserRendererProvider.ts";
import { ReactBrowserRouterProvider } from "./providers/ReactBrowserRouterProvider.ts";
import { ReactPageProvider } from "./providers/ReactPageProvider.ts";
import { ReactPrefetchProvider } from "./providers/ReactPrefetchProvider.ts";
import { ReactRuntimeRules } from "./providers/ReactRuntimeRules.ts";
import { RouterLocaleProvider } from "./providers/RouterLocaleProvider.ts";
import { ReactBootHealth } from "./services/ReactBootHealth.ts";
import { ReactChunkRecovery } from "./services/ReactChunkRecovery.ts";
import { ReactDeferred } from "./services/ReactDeferred.ts";
import { ReactPageService } from "./services/ReactPageService.ts";
import { ReactPrefetchCache } from "./services/ReactPrefetchCache.ts";
import { ReactRouter } from "./services/ReactRouter.ts";
import { ReactViewTransition } from "./services/ReactViewTransition.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./index.shared.ts";
export * from "./providers/ReactBrowserProvider.ts";
export * from "./providers/ReactBrowserRendererProvider.ts";
export * from "./providers/ReactBrowserRouterProvider.ts";
export * from "./providers/RouterLocaleProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

export const AlephaReactRouter = $module({
  name: "alepha.react.router",
  primitives: [$page],
  services: [
    ReactPageProvider,
    ReactBrowserRouterProvider,
    ReactBrowserProvider,
    ReactPrefetchProvider,
    ReactRouter,
    ReactViewTransition,
    ReactPrefetchCache,
    ReactDeferred,
    ReactBrowserRendererProvider,
    RouterLocaleProvider,
    ReactPageService,
    ReactBootHealth,
    ReactChunkRecovery,
    ReactRuntimeRules,
  ],
  register: (alepha) =>
    alepha
      .with(AlephaReact)
      .with(AlephaReactHead)
      .with(AlephaDateTime)
      .with(AlephaServer)
      .with(AlephaServerLinks)
      .with(ReactPageProvider)
      .with(ReactBrowserProvider)
      .with(ReactBrowserRouterProvider)
      .with(ReactBrowserRendererProvider)
      .with(ReactRuntimeRules)
      .with(RouterLocaleProvider)
      .with(ReactRouter),
});
