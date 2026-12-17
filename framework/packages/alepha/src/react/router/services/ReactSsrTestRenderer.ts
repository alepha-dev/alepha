import { $inject, Alepha, PipelineHandler } from "alepha";
import { $logger } from "alepha/logger";

import type {
  PagePrimitiveRenderOptions,
  PagePrimitiveRenderResult,
} from "../primitives/$page.ts";
import {
  ReactPageProvider,
  type ReactRouterState,
} from "../providers/ReactPageProvider.ts";
import { ReactServerTemplateProvider } from "../providers/ReactServerTemplateProvider.ts";
import { ReactSsrRenderer } from "./ReactSsrRenderer.ts";

/**
 * In-process SSR test renderer backing {@link ReactServerProvider.render} and
 * `$page.render()`.
 */
export class ReactSsrTestRenderer {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly pageApi = $inject(ReactPageProvider);
  protected readonly templateProvider = $inject(ReactServerTemplateProvider);
  protected readonly renderer = $inject(ReactSsrRenderer);

  /**
   * Render a registered page to an HTML string using the same streaming code
   * path as production, then collect it to string.
   */
  public async render(
    name: string,
    options: PagePrimitiveRenderOptions = {},
  ): Promise<PagePrimitiveRenderResult> {
    const page = this.pageApi.page(name);
    const url = new URL(this.pageApi.url(name, options));
    const state: ReactRouterState = {
      url,
      params: options.params ?? {},
      query: options.query ?? {},
      onError: () => null,
      layers: [],
      meta: {},
      head: {},
    };

    this.log.trace("Rendering", { url });

    await this.alepha.events.emit("react:server:render:begin", { state });

    const renderFn = async (
      _url: string,
    ): Promise<{
      html: string;
      redirect?: string;
    }> => {
      const { redirect, reactStream } = await this.renderer.renderPage(
        page,
        state,
      );
      if (redirect) {
        return { redirect, html: "" };
      }

      if (!options.html) {
        return { html: await this.renderer.streamToString(reactStream!) };
      }

      const htmlStream = this.templateProvider.createHtmlStream(
        reactStream!,
        state,
        {
          hydration: options.hydration ?? true,
        },
      );
      return { html: await this.renderer.streamToString(htmlStream) };
    };

    const allMiddleware = this.renderer.collectMiddleware(page);

    let result: { html: string; redirect?: string } | undefined;
    try {
      result = allMiddleware.length
        ? await new PipelineHandler(renderFn, allMiddleware).run(url.href)
        : await renderFn(url.href);
    } catch (e) {
      if ((e as { status?: number })?.status !== 401) {
        throw e;
      }

      const { redirect } = this.pageApi.denyGuardedPage(url);
      return { state, html: "", redirect };
    }

    if (!result) {
      const { redirect } = this.pageApi.denyGuardedPage(url);
      return { state, html: "", redirect };
    }

    if (result.redirect) {
      return { state, html: "", redirect: result.redirect };
    }

    await this.alepha.events.emit("react:server:render:end", {
      state,
      html: result.html,
    });

    return { state, html: result.html };
  }
}
