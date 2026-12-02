import { AuthLogin } from "@alepha/ui/auth";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import type { RealmConfig } from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { AlephaServerLinks } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  AlephaLorePersonaCards,
  lorePersonaCardsAtom,
  PersonaCardColors,
} from "../cards/index.browser.ts";
import type { LorePersona } from "../shared/lorePersonaSchema.ts";

/**
 * The login page of a public demo copy (#Q4600, #Q4694): under the sign-in
 * form, an "or" and one select of the personas, whose pick posts the
 * persona's id to the persona route.
 */
describe("the persona picker on the login page", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const realmConfig = {
    realmName: "users",
    authenticationMethods: [{ type: "CREDENTIALS", name: "credentials" }],
    settings: {
      username: "none",
      email: "required",
      phoneNumber: "none",
      registrationAllowed: false,
      resetPasswordAllowed: false,
    },
  } as unknown as RealmConfig;

  const persona = (n: number, role: string, avatar?: string): LorePersona => ({
    id: String(100 + n),
    number: n,
    name: `Persona ${n} Martin`,
    title: `Title ${n}`,
    email: `persona-${n}.acme@personas.invalid`,
    role,
    ...(avatar ? { avatar } : {}),
  });

  const withGithub = {
    ...realmConfig,
    authenticationMethods: [
      ...realmConfig.authenticationMethods,
      { type: "OAUTH2", name: "github" },
    ],
  } as unknown as RealmConfig;

  const mount = async (personas: LorePersona[], realm = realmConfig) => {
    alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks)
      .with(AlephaLorePersonaCards);
    await alepha.start();
    alepha.store.set(lorePersonaCardsAtom, { personas });
    return render(
      <AlephaContext.Provider value={alepha}>
        <AuthLogin realmConfig={realm} />
      </AlephaContext.Provider>,
    );
  };

  it("shows nothing outside public mode, where the snapshot is empty", async () => {
    await mount([]);
    expect(screen.queryByTestId("lore-persona-cards")).toBeNull();
  });

  it("offers one select under an or, whose pick posts the persona's id to the persona route", async () => {
    // The posted form, caught before jsdom would navigate.
    const posted: HTMLFormElement[] = [];
    const onSubmit = (event: Event) => {
      event.preventDefault();
      posted.push(event.target as HTMLFormElement);
    };
    document.addEventListener("submit", onSubmit);
    await mount([
      persona(
        1,
        "manager",
        "https://lore.example.app/public/persona-avatars/abc",
      ),
      persona(2, "clerk"),
      persona(3, "manager"),
    ]);
    const picker = screen.getByTestId("lore-persona-cards");
    expect(within(picker).getByText("OR")).toBeTruthy();
    // Inside the sign-in card, under its form: not a list below it.
    expect(picker.closest('[data-slot="card"]')).toBeTruthy();
    expect(screen.queryAllByTestId("lore-persona-card")).toHaveLength(0);

    within(screen.getByTestId("lore-persona-select"))
      .getByRole("combobox")
      .click();
    const option = await screen.findByRole("option", {
      name: /Persona 3 Martin/,
    });
    // Its title under the name, and its initials while the picture loads.
    expect(within(option).getByText("Title 3")).toBeTruthy();
    expect(within(option).getByText("P3")).toBeTruthy();
    fireEvent.click(option);

    await waitFor(() => expect(posted).toHaveLength(1));
    const form = posted[0]!;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/_lore/persona");
    expect(
      (form.querySelector('input[name="persona"]') as HTMLInputElement).value,
    ).toBe("103");
    expect(
      (form.querySelector('input[name="redirect"]') as HTMLInputElement).value,
    ).toBe("/");
    document.removeEventListener("submit", onSubmit);
  });

  it("is a button drawn like a provider's, joining their group under the card's one or", async () => {
    await mount([persona(1, "manager"), persona(2, "clerk")], withGithub);
    const picker = screen.getByTestId("lore-persona-cards");
    expect(within(picker).queryByText("OR")).toBeNull();
    expect(screen.getAllByText("OR")).toHaveLength(1);
    const trigger = within(screen.getByTestId("lore-persona-select")).getByRole(
      "combobox",
    );
    expect(trigger.textContent).toContain("Sign in as a persona");
    // No persona is named on the button: the list opens on a click.
    expect(trigger.textContent).not.toContain("Persona 1");
  });

  it("keeps a persona's colour from one visit to the next", () => {
    expect(PersonaCardColors.of(3)).toBe(PersonaCardColors.of(3));
    expect(PersonaCardColors.initials("Léa Martin")).toBe("LM");
  });
});
