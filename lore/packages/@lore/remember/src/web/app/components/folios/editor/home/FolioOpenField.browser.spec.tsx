import { I18n } from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, it } from "vitest";

import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import FolioFirstRun from "./FolioFirstRun.tsx";
import FolioOpenField, { type FolioOpenFieldProps } from "./FolioOpenField.tsx";

const at = "2026-12-22T10:00:00.000Z";
const infra = "00000000-0000-4000-8000-0000000000d1";

describe("the folio home", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(RememberI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(projectDirectoriesAtom, [
      { id: infra, name: "infra", shortId: 1 },
    ]);
    alepha.store.set(userFoliosAtom, [
      {
        id: "00000000-0000-4000-8000-000000000001",
        shortId: 7,
        createdAt: at,
        updatedAt: at,
        projectId: 1,
        title: "cloudflare",
        type: "text",
        protected: false,
        pinned: false,
        summary: "",
        directoryId: infra,
      },
    ]);
    return alepha;
  };

  const mountField = async (props: Partial<FolioOpenFieldProps>) => {
    const app = await boot();
    render(
      <AlephaContext.Provider value={app}>
        <FolioOpenField onOpen={() => {}} {...props} />
      </AlephaContext.Provider>,
    );
    return screen.getByTestId<HTMLInputElement>("folio-open-field");
  };

  it("opens the folio found and empties the field", async ({ expect }) => {
    const opened: number[] = [];
    const created: unknown[] = [];
    const field = await mountField({
      onOpen: (folio) => opened.push(folio.shortId),
      onCreate: (target) => created.push(target),
    });

    fireEvent.change(field, { target: { value: "cloud" } });
    fireEvent.click(screen.getByText("cloudflare"));

    expect(opened).toEqual([7]);
    expect(created).toEqual([]);
    expect(field.value).toBe("");
  });

  it("creates what was typed, in the directory it names", async ({
    expect,
  }) => {
    const created: unknown[] = [];
    const field = await mountField({
      onCreate: (target) => created.push(target),
    });

    fireEvent.change(field, { target: { value: "infra/dns" } });
    fireEvent.click(screen.getByTestId("folio-open-create"));

    expect(created).toEqual([{ title: "dns", directoryId: infra }]);
  });

  it("offers a reader nothing to create", async ({ expect }) => {
    const field = await mountField({});

    fireEvent.change(field, { target: { value: "anything" } });
    expect(screen.queryByTestId("folio-open-create")).toBeNull();
  });

  it("starts a project with a text, a table, a calendar or a dropped file", async ({
    expect,
  }) => {
    const calls: string[] = [];
    const app = await boot();
    render(
      <AlephaContext.Provider value={app}>
        <FolioFirstRun
          actions={{
            createFolio: () => calls.push("text"),
            createTable: () => calls.push("table"),
            createCalendar: () => calls.push("calendar"),
            createDirectory: () => calls.push("directory"),
            upload: () => calls.push("upload"),
            addFiles: (files) => calls.push(files[0].name),
          }}
        />
      </AlephaContext.Provider>,
    );

    for (const name of ["Text", "Table", "Calendar", "or drop any file"]) {
      fireEvent.click(screen.getByRole("button", { name }));
    }
    fireEvent.drop(screen.getByTestId("folio-first-run"), {
      dataTransfer: { types: ["Files"], files: [new File(["x"], "a.zip")] },
    });

    expect(calls).toEqual(["text", "table", "calendar", "upload", "a.zip"]);
  });

  it("tells a reader there is nothing, and offers nothing", async ({
    expect,
  }) => {
    const app = await boot();
    render(
      <AlephaContext.Provider value={app}>
        <FolioFirstRun />
      </AlephaContext.Provider>,
    );
    expect(screen.getByText("No folio yet")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
