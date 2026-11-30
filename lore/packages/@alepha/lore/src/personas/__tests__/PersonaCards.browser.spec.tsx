import { AuthLogin } from "@alepha/ui/auth";
import { fireEvent, render, screen, within } from "@testing-library/react";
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
 * The login page of a public demo copy (#Q4600): a card per persona under
 * the sign-in card, grouped by role, searchable past 12, each a form that
 * posts its id to the persona route.
 */
describe("persona cards on the login page", () => {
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

  const mount = async (personas: LorePersona[]) => {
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
        <AuthLogin realmConfig={realmConfig} />
      </AlephaContext.Provider>,
    );
  };

  it("shows nothing outside public mode, where the snapshot is empty", async () => {
    await mount([]);
    expect(screen.queryByTestId("lore-persona-cards")).toBeNull();
  });

  it("shows a card per persona, grouped by role, each posting its id to the persona route", async () => {
    await mount([
      persona(
        1,
        "manager",
        "https://lore.example.app/public/persona-avatars/abc",
      ),
      persona(2, "clerk"),
      persona(3, "manager"),
    ]);
    const cards = screen.getAllByTestId("lore-persona-card");
    expect(cards).toHaveLength(3);
    expect(screen.getAllByText("manager").length).toBeGreaterThan(0);

    const form = cards[0]!.closest("form") as HTMLFormElement;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/_lore/persona");
    expect(
      (form.querySelector('input[name="persona"]') as HTMLInputElement).value,
    ).toBe("101");
    expect(
      (form.querySelector('input[name="redirect"]') as HTMLInputElement).value,
    ).toBe("/");
    // Initials while the picture loads, or when it does not.
    expect(within(cards[1]!).getByText("P3")).toBeTruthy();
  });

  it("offers a search past 12 personas", async () => {
    await mount(Array.from({ length: 13 }, (_, i) => persona(i + 1, "clerk")));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "Persona 13" } });
    expect(screen.getAllByTestId("lore-persona-card")).toHaveLength(1);
  });

  it("keeps a persona's colour from one visit to the next", () => {
    expect(PersonaCardColors.of(3)).toBe(PersonaCardColors.of(3));
    expect(PersonaCardColors.initials("Léa Martin")).toBe("LM");
  });
});
