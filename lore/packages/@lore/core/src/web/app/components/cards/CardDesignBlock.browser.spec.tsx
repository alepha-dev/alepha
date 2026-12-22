import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, FileSources } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, beforeEach, describe, it } from "vitest";

import { CardBlockViewRegistry } from "../../registries/CardBlockViewRegistry.ts";
import { I18n } from "../../services/I18n.ts";
import CardBlockView from "./CardBlockView.tsx";

/**
 * A mockup a bot drew (#Q5989): its page in a frame with no right at all,
 * named as a mockup by Lore, in the reader's theme. That nothing in it runs
 * or loads is a browser's to say: `apps/e2e/web/card-design.spec.ts`.
 */
describe("CardDesignBlock", () => {
  let alepha: Alepha | undefined;

  beforeEach(() => {
    // jsdom has none.
    globalThis.ResizeObserver ??= class {
      public observe() {}
      public unobserve() {}
      public disconnect() {}
    };
  });

  afterEach(async () => {
    document.documentElement.className = "";
    document.documentElement.removeAttribute("style");
    await alepha?.stop();
    alepha = undefined;
  });

  class Pages extends FileSources {
    public static html = "";
    public static status = 200;

    public override async fetch(): Promise<Response> {
      return new Response(Pages.html, { status: Pages.status });
    }
  }

  const mount = async (html: string, status = 200) => {
    Pages.html = html;
    Pages.status = status;
    alepha = Alepha.create()
      .with({ provide: FileSources, use: Pages })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(CardBlockViewRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <CardBlockView
          block={{
            type: "design",
            title: "Cart",
            height: 320,
            file: "0193f000-0000-7000-8000-000000000001",
          }}
          renderMarkdown={(markdown) => <div>{markdown}</div>}
        />
      </AlephaContext.Provider>,
    );
  };

  // Once its page is in it: the frame is drawn before that.
  const frame = async () => {
    const drawn = (await screen.findByTestId(
      "card-design-frame",
    )) as HTMLIFrameElement;
    await waitFor(() => {
      if (!drawn.srcdoc) throw new Error("no page in the frame yet");
    });
    return drawn;
  };

  const page = (it: HTMLIFrameElement) =>
    new DOMParser().parseFromString(it.srcdoc, "text/html");

  it("draws the page in a frame with an empty sandbox, under Lore's own label", async ({
    expect,
  }) => {
    await mount('<button onclick="alert(1)">Pay</button>');
    const drawn = await frame();
    expect(drawn.getAttribute("sandbox")).toBe("");
    expect(drawn.style.height).toBe("320px");
    const label = within(screen.getByTestId("card-design"));
    expect(label.getByText("Mockup")).toBeTruthy();
    expect(label.getByText("Cart")).toBeTruthy();
    // The page is in the frame, never in Lore's document.
    expect(screen.queryByText("Pay")).toBeNull();
    expect(page(drawn).querySelector("button")?.textContent).toBe("Pay");
  });

  it("puts its policy first, and takes off scripts, remote tags and links", async ({
    expect,
  }) => {
    await mount(
      [
        "<!doctype html><html lang=en><head>",
        '<meta http-equiv="refresh" content="0;url=https://example.com">',
        '<link rel="preconnect" href="https://example.com">',
        "<style>p{color:red}</style></head>",
        '<body class="shop"><script>alert(1)</script>',
        '<a href="https://example.com" ping="https://example.com">Terms</a>',
        '<svg><a xlink:href="https://example.com"><text>x</text></a></svg>',
        "<p>Cart</p></body></html>",
      ].join(""),
    );
    const drawn = page(await frame());
    const policy = drawn.head.firstElementChild!;
    expect(policy.getAttribute("http-equiv")).toBe("Content-Security-Policy");
    expect(policy.getAttribute("content")).toContain("default-src 'none'");
    expect(drawn.querySelector("script, link")).toBeNull();
    expect(drawn.documentElement.outerHTML).not.toContain("example.com");
    expect(drawn.body.className).toBe("shop");
    expect(drawn.head.innerHTML).toContain("p{color:red}");
    expect(drawn.body.textContent).toContain("Terms");
  });

  it("leaves no link an animation, a formula or a second parse would bring back", async ({
    expect,
  }) => {
    await mount(
      [
        '<svg><a><set attributeName="href" to="https://example.com"/>',
        '<animate attributeName="href" values="https://example.com"/>',
        "<rect/></a></svg>",
        '<math href="https://example.com"><mi>x</mi></math>',
        '<math href="data:text/html,Pay"><mi>y</mi></math>',
        // Text to the first parser, a link to the one that reads it back.
        "<form><math><mtext></form><form><mglyph><style></math>",
        '<a href="https://example.com">Pay</a>',
      ].join(""),
    );
    const drawn = page(await frame());
    expect(drawn.querySelector("set, animate")).toBeNull();
    expect(drawn.querySelector("[href]")).toBeNull();
  });

  it("keeps an image's own data and a reference inside the page", async ({
    expect,
  }) => {
    await mount(
      '<svg><image href="data:image/png;base64,AA"/><use href="#cart"/></svg>',
    );
    const drawn = page(await frame());
    expect(drawn.querySelector("image")?.getAttribute("href")).toContain(
      "data:image/png",
    );
    expect(drawn.querySelector("use")?.getAttribute("href")).toBe("#cart");
  });

  it("carries the reader's theme, and follows it from light to dark", async ({
    expect,
  }) => {
    const root = document.documentElement;
    root.style.setProperty("--background", "white");
    root.style.setProperty("--radius", "4px");
    await mount("<p>Cart</p>");
    const drawn = await frame();
    expect(drawn.srcdoc).toContain("--background:white;");
    expect(drawn.srcdoc).toContain("--radius:4px;");
    expect(drawn.srcdoc).toContain("color-scheme:light");
    await act(async () => {
      root.style.setProperty("--background", "black");
      root.className = "dark";
      await Promise.resolve();
    });
    expect(drawn.srcdoc).toContain("--background:black;");
    expect(drawn.srcdoc).toContain("color-scheme:dark");
  });

  it("opens at full size, at a phone's and a desktop's width", async ({
    expect,
  }) => {
    await mount("<p>Cart</p>");
    await frame();
    fireEvent.click(screen.getByTestId("card-design-open"));
    const canvas = await screen.findByTestId("card-design-canvas");
    expect(canvas.dataset.width).toBe("1280");
    fireEvent.click(screen.getByRole("radio", { name: "Phone" }));
    expect(screen.getByTestId("card-design-canvas").dataset.width).toBe("390");
    expect(
      within(screen.getByTestId("card-design-canvas"))
        .getByTestId("card-design-frame")
        .getAttribute("sandbox"),
    ).toBe("");
  });

  it("says when the page could not be read", async ({ expect }) => {
    await mount("", 404);
    expect(
      await screen.findByText("This mockup could not be read."),
    ).toBeTruthy();
    expect(screen.queryByTestId("card-design-frame")).toBeNull();
  });
});
