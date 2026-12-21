import { cleanup, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { afterEach, describe, expect, it } from "vitest";

import { AlephaContext, AlephaReact, useFileSource } from "../index.ts";

const Picture = (props: { url?: string }) => (
  <img alt="" data-testid="picture" src={useFileSource(props.url)} />
);

describe("useFileSource", () => {
  afterEach(cleanup);

  it("is the URL itself on the web, from the first render", async () => {
    const alepha = Alepha.create().with(AlephaReact);
    await alepha.start();
    const { getByTestId } = render(
      <AlephaContext.Provider value={alepha}>
        <Picture url="/api/files/one" />
      </AlephaContext.Provider>,
    );
    expect(getByTestId("picture").getAttribute("src")).toBe("/api/files/one");
    await alepha.stop();
  });

  it("answers outside an app, and for no file", () => {
    const { getByTestId, rerender } = render(<Picture url="/logo.png" />);
    expect(getByTestId("picture").getAttribute("src")).toBe("/logo.png");
    rerender(<Picture />);
    expect(getByTestId("picture").getAttribute("src")).toBeNull();
  });
});
