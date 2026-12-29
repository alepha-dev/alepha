import { Alepha } from "alepha";
import {
  $page,
  AlephaReactRouter,
  ReactRouter,
  Redirection,
} from "alepha/react/router";
import { HttpError } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { CoreWebBoot } from "./CoreWebBoot.ts";

/**
 * A 401 while the first page of an app shell loads: no server rendered it, so
 * the router holds no state yet (#Q6189).
 */
describe("a request refused with a 401 before any page is shown", () => {
  class Pages {
    home = $page({ path: "/", component: () => "Home" });
    login = $page({ path: "/auth/login", component: () => "Sign in" });
    register = $page({ path: "/auth/register", component: () => "Sign up" });
  }

  const setup = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with(AlephaReactRouter)
      .with(Pages)
      .with(CoreWebBoot);
    await alepha.start();
    // As it is while the first page loads: nothing committed.
    alepha.store.set("alepha.react.router.state", undefined);
    return (status: number) =>
      alepha.events.emit("client:request:error", {
        error: new HttpError({ status }),
      });
  };

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("redirects that page to the sign-in page, with where it was going", async ({
    expect,
  }) => {
    const refuse = await setup();
    window.history.replaceState(null, "", "/acme/quests");

    const error = await refuse(401).then(
      () => undefined,
      (it: unknown) => it,
    );

    expect(error).toBeInstanceOf(Redirection);
    expect((error as InstanceType<typeof Redirection>).data.redirect).toBe(
      "/auth/login?redirect=%2Facme%2Fquests",
    );
  });

  it("leaves the sign-in page, and any other refusal, alone", async ({
    expect,
  }) => {
    const refuse = await setup();
    window.history.replaceState(null, "", "/acme/quests");
    await expect(refuse(403)).resolves.not.toThrow();

    for (const path of ["/auth/login", "/auth/register"]) {
      window.history.replaceState(null, "", path);
      await expect(refuse(401)).resolves.not.toThrow();
    }
  });

  it("keeps a sign-up on its page when its code is refused, and sends any other page to sign in (#Q6523)", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with(AlephaReactRouter)
      .with(Pages)
      .with(CoreWebBoot);
    await alepha.start();
    const router = alepha.inject(ReactRouter<Pages>);
    const refuse = () =>
      alepha.events.emit("client:request:error", {
        error: new HttpError({ status: 401 }),
      });

    await router.push("/auth/register");
    await refuse();
    expect(router.state.url.pathname).toBe("/auth/register");

    await router.push("/");
    await refuse();
    expect(router.state.url.pathname).toBe("/auth/login");
  });
});
