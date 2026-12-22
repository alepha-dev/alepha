import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { afterEach, describe, expect, it } from "vitest";

import FolioTitle from "./FolioTitle.tsx";

let alepha: Alepha | undefined;

const show = async (onChange?: (title: string) => void) => {
  alepha = Alepha.create().with(AlephaReactI18n);
  await alepha.start();
  render(
    <AlephaContext.Provider value={alepha}>
      <div data-slot="folio-document">
        <FolioTitle value="cloudflare" onChange={onChange} />
        <div className="cm-content" tabIndex={-1} data-testid="text" />
      </div>
    </AlephaContext.Provider>,
  );
};

describe("FolioTitle", () => {
  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("keeps a pasted title on one line", async () => {
    const titles: string[] = [];
    await show((title) => titles.push(title));

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "one\ntwo" },
    });

    expect(titles).toEqual(["one two"]);
  });

  it("goes to the text on Enter", async () => {
    await show(() => {});

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(document.activeElement).toBe(screen.getByTestId("text"));
  });

  it("is plain text for a reader who cannot write", async () => {
    await show();

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("heading").textContent).toBe("cloudflare");
  });
});
