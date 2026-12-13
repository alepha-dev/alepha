import { virtualClientFake } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { NotFoundError } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import { legalPagesAtom } from "../src/web/app/atoms/legalPagesAtom.ts";
import { CoreRouter } from "../src/web/app/CoreRouter.ts";

/**
 * What the admin wrote, as the two anonymous reads answer it.
 */
let written: Partial<Record<"notice" | "privacy" | "terms", string>> = {};
let listCalls = 0;

class FakeLegalLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getLegalPages: async () => {
        listCalls += 1;
        return {
          notice: !!written.notice,
          privacy: !!written.privacy,
          terms: !!written.terms,
        };
      },
      getLegalPage: async ({ params }: { params: { page: "notice" } }) => {
        const content = written[params.page];
        if (!content) {
          throw new NotFoundError("Not found");
        }
        return { content };
      },
      getRealmConfig: async () => ({ settings: {} }),
    });
  }
}

/**
 * The legal routes and the links' atom (#Q5022): an empty page is not found,
 * a written one renders its Markdown, and the loaders say which pages exist
 * before the first paint.
 */
describe("CoreRouter legal pages", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    written = {};
    listCalls = 0;
  });

  const start = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLegalLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const router = alepha.inject(CoreRouter);
    await alepha.start();
    return router;
  };

  const loader = (page: { options: { loader?: unknown } }) =>
    page.options.loader as (ctx: Record<string, unknown>) => Promise<unknown>;

  it("answers not found for every page while the admin wrote none, and links none", async ({
    expect,
  }) => {
    const router = await start();

    for (const page of [
      router.legalNotice,
      router.legalPrivacy,
      router.legalTerms,
    ]) {
      await expect(loader(page)({})).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(alepha!.store.get(legalPagesAtom)).toMatchObject({
      notice: false,
      privacy: false,
      terms: false,
    });

    // The layout's handler would show the generic error page in production:
    // each legal page answers its own 404 with the not-found page.
    const handler = router.legalNotice.options.errorHandler as (
      error: Error,
    ) => unknown;
    expect(handler(new NotFoundError("Page not found"))).toBeTruthy();
    expect(handler(new Error("boom"))).toBeUndefined();
  });

  it("renders a written page's Markdown and links the pages that exist", async ({
    expect,
  }) => {
    written = { terms: "# Terms", privacy: "We keep your email." };
    const router = await start();

    expect(await loader(router.legalTerms)({})).toEqual({
      content: "# Terms",
    });
    await expect(loader(router.legalNotice)({})).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(alepha!.store.get(legalPagesAtom)).toEqual({
      loaded: true,
      notice: false,
      privacy: true,
      terms: true,
    });

    // The empty page answers 404, so a crawler does not index it; a written
    // one keeps its status.
    const status = (page: { options: { onServerResponse?: unknown } }) => {
      const reply: { status?: number } = {};
      (page.options.onServerResponse as (r: unknown) => void)({ reply });
      return reply.status;
    };
    expect(router.legalNotice.options.stream).toBe(false);
    expect(status(router.legalNotice)).toBe(404);
    expect(status(router.legalTerms)).toBeUndefined();
  });

  it("sets the links from the sign-in and sign-up loaders, and reads them once", async ({
    expect,
  }) => {
    written = { notice: "Published by Acme." };
    const router = await start();

    await loader(router.login)({ query: {} });
    expect(alepha!.store.get(legalPagesAtom).notice).toBe(true);
    await loader(router.register)({ query: {} });
    expect(listCalls).toBe(1);
  });
});
