import { DialogProvider } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  currentProjectMemberAtom,
  I18n,
} from "@lore/core/web";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import AppSettingsProtect from "./AppSettingsProtect.tsx";

const anInstance = (
  overrides: Partial<AppInstanceResource> = {},
): AppInstanceResource =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    projectId: 1,
    app: "acme",
    env: "staging",
    ephemeral: false,
    createdAt: "2026-08-01T10:00:00.000Z",
    updatedAt: "2026-08-01T10:00:00.000Z",
    ...overrides,
  }) as never;

const aCloudflareAccount = () => ({
  id: "00000000-0000-4000-8000-000000000009",
  name: "edge",
  provider: "cloudflare",
});

const aMachine = () => ({
  id: "00000000-0000-4000-8000-000000000010",
  slug: "vps",
});

/**
 * Protect the app's section (#Q4795): no deploy row and no rotation button,
 * and the credential opens in a dialog, whether Show password asked for it or
 * a first protect generated it.
 */
describe("AppSettingsProtect", () => {
  const containers: Alepha[] = [];

  afterEach(async () => {
    await Promise.all(containers.splice(0).map((it) => it.stop()));
  });

  const mount = async (
    instance: AppInstanceResource,
    more: Record<string, (...args: any[]) => unknown> = {},
  ) => {
    const calls: string[] = [];
    // Each action the section calls answers what the server would.
    const answers: Record<string, (...args: any[]) => unknown> = {
      getAppProtection: () => ({
        protected: true,
        username: "acme",
        password: "s3cret-password-xyz",
      }),
      protectApp: () => ({
        username: "acme",
        password: "generated-password-abc",
        generated: true,
      }),
      getApp: () => ({ ...instance, siteGate: { username: "acme" } }),
      ...more,
    };
    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return new Proxy(
          {},
          {
            get:
              (_target, name: string) =>
              async (...args: any[]) => {
                calls.push(name);
                return answers[name]?.(...args) ?? {};
              },
          },
        );
      }
    }

    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ShipI18n);
    await alepha.start();
    containers.push(alepha);

    alepha.store.set(currentProjectAtom, projectFixture());
    alepha.store.set(currentProjectMemberAtom, {
      id: "00000000-0000-4000-8000-000000000003",
      createdAt: "2026-08-01T10:00:00.000Z",
      updatedAt: "2026-08-01T10:00:00.000Z",
      organizationId: projectFixture().organizationId,
      userId: "00000000-0000-4000-8000-000000000001",
      rank: "owner",
    });
    alepha.store.set(currentInstanceAtom, instance);

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AppSettingsProtect />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    return { view, calls };
  };

  it("offers Show password and Remove protection on a protected copy, and nothing about the next deploy", async ({
    expect,
  }) => {
    const { view } = await mount(
      anInstance({ siteGate: { username: "acme" } } as never),
    );

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /show password/i }),
      ).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", { name: /remove protection/i }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /new password/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /redeploy/i })).toBeNull();
    expect(view.container.textContent).not.toMatch(/next deploy/i);
    expect(screen.queryByTestId("app-settings-redeploy-blocked")).toBeNull();
  });

  it("says a blocked scheduled redeploy with its reason, and Try again queues one and clears it (#Q4796)", async ({
    expect,
  }) => {
    const blocked = anInstance({
      siteGate: { username: "acme" },
      redeployReason: "protection changed",
      redeployError: "The persona snapshot is over its 64 KiB cap.",
    } as never);
    const redeploys: unknown[] = [];
    const { calls } = await mount(blocked, {
      redeployApp: (input: unknown) => {
        redeploys.push(input);
        return { deploymentId: "00000000-0000-4000-8000-0000000000dd" };
      },
      getApp: () => ({ ...blocked, redeployError: undefined }),
    });

    const alert = await screen.findByTestId("app-settings-redeploy-blocked");
    expect(alert.getAttribute("role")).toBe("alert");
    // Room above it as below, off the row above (#Q5860).
    expect(alert.parentElement?.className).toContain("py-3");
    expect(alert.textContent).toContain("Lore could not redeploy this copy");
    expect(alert.textContent).toContain(
      "The persona snapshot is over its 64 KiB cap.",
    );

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() =>
      expect(screen.queryByTestId("app-settings-redeploy-blocked")).toBeNull(),
    );
    expect(redeploys).toEqual([
      {
        params: { projectId: projectFixture().id, app: "acme", env: "staging" },
        body: { reason: "protection changed" },
      },
    ]);
    expect(calls).toContain("getApp");
  });

  it("opens the credential in a dialog on Show password", async ({
    expect,
  }) => {
    const { view, calls } = await mount(
      anInstance({ siteGate: { username: "acme" } } as never),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /show password/i }),
    );

    const dialog = await screen.findByTestId("app-protect-credential-dialog");
    expect(calls).toContain("getAppProtection");
    expect(dialog.textContent).toContain("Site credential");
    expect(dialog.textContent).toContain("acme");
    expect(dialog.textContent).toContain("s3cret-password-xyz");
    // In the dialog, not drawn inline in the section.
    expect(
      view.container.querySelector("#protect")?.textContent ?? "",
    ).not.toContain("s3cret-password-xyz");
    expect(
      screen.getByRole("button", { name: /copy the password/i }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^done$/i }));
    await waitFor(() =>
      expect(screen.queryByTestId("app-protect-credential-dialog")).toBeNull(),
    );
  });

  it("shows an unprotected copy one Protect the app button, not the fields (#Q5171)", async ({
    expect,
  }) => {
    const { view } = await mount(anInstance());

    await screen.findByRole("button", { name: /protect the app/i });
    expect(view.container.querySelector("#protect input")).toBeNull();
    expect(screen.queryByTestId("app-protect-dialog")).toBeNull();
  });

  it("asks the username and password in a dialog, then opens the generated password in the credential dialog", async ({
    expect,
  }) => {
    const bodies: unknown[] = [];
    const { calls } = await mount(anInstance(), {
      protectApp: (input: { body: unknown }) => {
        bodies.push(input.body);
        return {
          username: "staging",
          password: "generated-password-abc",
          generated: true,
        };
      },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: /protect the app/i }),
    );
    const form = await screen.findByTestId("app-protect-dialog");
    expect(calls).not.toContain("protectApp");
    fireEvent.change(within(form).getByLabelText(/username/i), {
      target: { value: "staging" },
    });
    fireEvent.click(
      within(form).getByRole("button", { name: /protect the app/i }),
    );

    const dialog = await screen.findByTestId("app-protect-credential-dialog");
    expect(bodies).toEqual([{ username: "staging" }]);
    expect(dialog.textContent).toContain("generated-password-abc");
    await waitFor(() =>
      expect(screen.queryByTestId("app-protect-dialog")).toBeNull(),
    );
  });

  it("enables Protect the app from 10 typed password characters, not fewer (#Q5859)", async ({
    expect,
  }) => {
    const bodies: unknown[] = [];
    await mount(anInstance(), {
      protectApp: (input: { body: unknown }) => {
        bodies.push(input.body);
        return { username: "acme", password: "ten-chars!", generated: false };
      },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: /protect the app/i }),
    );
    const form = await screen.findByTestId("app-protect-dialog");
    const submit = within(form).getByRole("button", {
      name: /protect the app/i,
    });
    const password = form.querySelector(
      'input[autocomplete="new-password"]',
    ) as HTMLInputElement;
    expect(form.textContent).toContain("at least 10 characters");

    fireEvent.change(password, { target: { value: "nine-char" } });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(true));

    fireEvent.change(password, { target: { value: "ten-chars!" } });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(bodies).toEqual([{ password: "ten-chars!" }]));
  });

  it("closes the dialog on Cancel without protecting anything", async ({
    expect,
  }) => {
    const { calls } = await mount(anInstance());

    fireEvent.click(
      await screen.findByRole("button", { name: /protect the app/i }),
    );
    const form = await screen.findByTestId("app-protect-dialog");
    fireEvent.click(within(form).getByRole("button", { name: /cancel/i }));

    await waitFor(() =>
      expect(screen.queryByTestId("app-protect-dialog")).toBeNull(),
    );
    expect(calls).not.toContain("protectApp");
  });

  it("keeps a server error in the dialog, with the dialog open", async ({
    expect,
  }) => {
    await mount(anInstance(), {
      protectApp: () => {
        throw new AlephaError("The copy is being deployed, try again shortly.");
      },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: /protect the app/i }),
    );
    const form = await screen.findByTestId("app-protect-dialog");
    fireEvent.click(
      within(form).getByRole("button", { name: /protect the app/i }),
    );

    const error = await within(form).findByTestId("app-protect-error");
    expect(error.textContent).toContain("being deployed");
    expect(screen.getByTestId("app-protect-dialog")).toBeTruthy();
    expect(screen.queryByTestId("app-protect-credential-dialog")).toBeNull();
  });

  it("keeps the Cloudflare public-files note on a Cloudflare copy", async ({
    expect,
  }) => {
    const { view } = await mount(
      anInstance({ account: aCloudflareAccount() } as never),
    );

    await waitFor(() =>
      expect(view.container.textContent).toMatch(/stay public/i),
    );
  });

  it("leaves the note out on a machine copy", async ({ expect }) => {
    const { view } = await mount(anInstance({ machine: aMachine() } as never));

    await waitFor(() =>
      expect(view.container.textContent).toMatch(/protect the app/i),
    );
    expect(view.container.textContent).not.toMatch(/stay public/i);
  });
});
