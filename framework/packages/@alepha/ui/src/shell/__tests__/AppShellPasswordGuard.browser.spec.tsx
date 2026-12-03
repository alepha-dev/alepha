import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { AlephaServerLinks, LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppShell } from "../AppShell.tsx";

/**
 * The signed-in user's sign-in methods: a password an admin marked
 * temporary ("Require a new password at next sign-in").
 */
class Links extends LinkProvider {
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async () =>
            name === "listMyIdentities"
              ? [{ provider: "credentials", mustChangePassword: true }]
              : undefined;
          action.can = () => true;
          return action;
        },
      },
    );
  }
}

/**
 * The shell enforces a temporary password: it mounts `AccountPasswordGuard`,
 * which was mounted nowhere, so the mark an admin set was stored and never
 * acted on. An embedded shell leaves it to the layout around it.
 */
describe("AppShell temporary password", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (embedded: boolean) => {
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaServerLinks);
    await alepha.start();
    alepha.store.set(currentUserAtom, { id: "user-1", roles: ["user"] });
    render(
      <AlephaContext.Provider value={alepha}>
        <AppShell nav={[]} embedded={embedded}>
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );
  };

  it("asks a user whose password is temporary for a new one", async () => {
    await mount(false);

    expect(
      await screen.findByRole("dialog", { name: "Change password" }),
    ).toBeTruthy();
  });

  it("leaves it to the layout when embedded", async () => {
    await mount(true);

    // Long enough for the identities to have been read had it been mounted.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
