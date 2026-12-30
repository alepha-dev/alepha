import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackVariablesTab from "./StackVariablesTab.tsx";

/**
 * The server: two variables set, and one the newest revision requires.
 */
class FakeLinkProvider extends LinkProvider {
  sent: Array<[string, any]> = [];
  set = ["API_TOKEN", "DB_PASSWORD"];

  override client(): any {
    return virtualClientFake({
      listStackVariables: async () => ({
        items: this.set.map((key) => ({
          id: key,
          key,
          valuePrefix: key === "API_TOKEN" ? "ghp_" : "",
          generated: key === "DB_PASSWORD",
          updatedAt: "2026-12-01T10:00:00.000Z",
        })),
      }),
      listStackServices: async () => ({
        services: [],
        volumes: [],
        newestVariables: [
          { name: "DB_PASSWORD", required: true, services: ["db"] },
          { name: "SMTP_URL", required: true, services: ["web", "worker"] },
          { name: "TAG", required: false, services: ["web"] },
        ],
      }),
      setStackVariable: async ({ body }: any) => {
        this.sent.push(["set", body]);
        this.set = [...new Set([...this.set, body.key])];
        return {};
      },
      removeStackVariable: async ({ query }: any) => {
        this.sent.push(["remove", query]);
        this.set = this.set.filter((it) => it !== query.key);
        return { ok: true };
      },
      importStackVariables: async ({ body }: any) => {
        this.sent.push(["import", body]);
        return { items: [] };
      },
    });
  }
}

class Routes {
  variables = $page({
    name: "stackVariables",
    path: "/variables",
    component: () => null,
  });
}

/**
 * The Variables tab (#Q6642): what is set and what is missing in one table,
 * and a panel that writes a value and never shows one.
 */
describe("StackVariablesTab", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
    // The wide page: the panel beside the table.
    window.matchMedia = ((query: string) => ({
      matches: query.includes("min-width: 1024px"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })) as never;
  });

  afterEach(async () => {
    cleanup();
    window.history.replaceState({}, "", "/");
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    path: `/${string}` = "/variables",
    permissions: string[] = ["*"],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
      permissions,
    } as never);
    await alepha.inject(ReactRouter).push(path);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <StackVariablesTab
            target={{ projectId: 1, stackId: "s1", environmentId: "e1" }}
            latestRevision={7}
            serviceHref={(service) => `/services?service=${service}`}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("stack-variable-missing");
    return alepha.inject(LinkProvider) as FakeLinkProvider;
  };

  const rows = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.textContent);
  const panel = () => screen.findByTestId("stack-variable-panel");
  const type = (testId: string, value: string) =>
    fireEvent.change(
      screen.getByTestId(testId).querySelector("input, textarea") as Element,
      { target: { value } },
    );

  it("lists the missing one first, then what is set, with the services that read each", async ({
    expect,
  }) => {
    await show();
    expect(rows()[0]).toContain("SMTP_URLRequired by revision 7web, worker");
    expect(rows()[1]).toContain("API_TOKENghp_");
    expect(rows()[2]).toContain("DB_PASSWORDGenerateddb");
  });

  it("sets the missing one from its panel, then lists it with the others", async ({
    expect,
  }) => {
    const server = await show("/variables?variable=SMTP_URL");
    const open = await panel();
    expect(open.textContent).toContain("Never");
    const save = within(open).getByTestId("stack-variable-save");
    expect(save).toHaveProperty("disabled", true);
    type("stack-variable-value", "smtp://mail.example.test");
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    fireEvent.click(save);
    await waitFor(() =>
      expect(server.sent).toEqual([
        ["set", { key: "SMTP_URL", value: "smtp://mail.example.test" }],
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("stack-variable-missing")).toBeNull(),
    );
    expect(document.body.innerHTML).not.toContain("smtp://mail");
  });

  it("generates a value on the server", async ({ expect }) => {
    const server = await show("/variables?variable=DB_PASSWORD");
    const open = await panel();
    fireEvent.click(within(open).getByRole("switch"));
    await waitFor(() =>
      expect(within(open).queryByTestId("stack-variable-value")).toBeNull(),
    );
    fireEvent.click(within(open).getByTestId("stack-variable-save"));
    await waitFor(() =>
      expect(server.sent).toEqual([
        ["set", { key: "DB_PASSWORD", generate: 64 }],
      ]),
    );
  });

  it("adds one by its name, as written, and opens it", async ({ expect }) => {
    const server = await show();
    fireEvent.click(screen.getByTestId("stack-variable-add"));
    await panel();
    type("stack-variable-key", "smtp_user");
    type("stack-variable-value", "mailer");
    const save = screen.getByTestId("stack-variable-save");
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    fireEvent.click(save);
    await waitFor(() =>
      expect(server.sent).toEqual([
        ["set", { key: "smtp_user", value: "mailer" }],
      ]),
    );
    await waitFor(() =>
      expect(window.location.search).toContain("variable=smtp_user"),
    );
  });

  it("asks before it removes one, then closes its panel", async ({
    expect,
  }) => {
    const server = await show("/variables?variable=API_TOKEN");
    fireEvent.click(within(await panel()).getByTestId("stack-variable-remove"));
    const dialog = await screen.findByRole("alertdialog");
    expect(server.sent).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(server.sent).toEqual([["remove", { key: "API_TOKEN" }]]),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("stack-variable-panel")).toBeNull(),
    );
  });

  it("opens an optional one nobody set, which a service's panel links to", async ({
    expect,
  }) => {
    await show("/variables?variable=TAG");
    expect((await panel()).textContent).toContain("web");
  });

  it("imports a .env in one request, each name as written", async ({
    expect,
  }) => {
    const server = await show();
    fireEvent.click(screen.getByTestId("stack-variables-import"));
    const field = await screen.findByTestId("stack-variables-import-text");
    fireEvent.change(field, {
      target: { value: "db_password=lower\nDB_PASSWORD=upper\n1BAD=x\n" },
    });
    const preview = await screen.findByTestId("stack-variables-import-preview");
    expect(
      [...preview.querySelectorAll("li")].map((it) => it.textContent),
    ).toEqual([
      "Newdb_passwordline 1",
      "ReplacedDB_PASSWORDline 2",
      expect.stringContaining("Refused"),
    ]);
    fireEvent.click(screen.getByTestId("stack-variables-import-submit"));
    await waitFor(() =>
      expect(server.sent).toEqual([
        [
          "import",
          {
            entries: [
              { key: "db_password", value: "lower" },
              { key: "DB_PASSWORD", value: "upper" },
            ],
          },
        ],
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("stack-variables-import-preview")).toBeNull(),
    );
  });

  it("shows who only reads the names, and no way to write", async ({
    expect,
  }) => {
    await show("/variables?variable=API_TOKEN", ["app:read"]);
    const open = await panel();
    expect(within(open).queryByTestId("stack-variable-form")).toBeNull();
    expect(within(open).queryByTestId("stack-variable-remove")).toBeNull();
    expect(screen.queryByTestId("stack-variable-add")).toBeNull();
    expect(screen.queryByTestId("stack-variables-import")).toBeNull();
  });
});
