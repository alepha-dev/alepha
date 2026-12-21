import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, FileSources, useFileSource } from "alepha/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CapacitorConfigProvider,
  MemoryCapacitorConfigProvider,
  MemoryShareProvider,
  NativeFileSources,
  NativeSession,
  ShareProvider,
} from "../index.ts";

/**
 * Stands in for the session: only its access token matters here.
 */
class FakeSession extends NativeSession {
  public token?: string = "ada-token";

  public override async accessToken(): Promise<string | undefined> {
    return this.token;
  }
}

const Picture = (props: { url: string }) => (
  <img alt="" data-testid="picture" src={useFileSource(props.url)} />
);

describe("NativeFileSources", () => {
  const containers: Alepha[] = [];
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  let made = 0;
  let revoked: string[] = [];
  let status = 200;
  const fetched = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: status < 400,
    status,
    blob: async () => new Blob(["%PDF"], { type: "application/pdf" }),
  }));

  beforeEach(() => {
    made = 0;
    revoked = [];
    status = 200;
    fetched.mockClear();
    vi.stubGlobal("fetch", fetched);
    URL.createObjectURL = () => `blob:file-${++made}`;
    URL.revokeObjectURL = (url) => void revoked.push(url);
  });

  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    await Promise.all(containers.splice(0).map((it) => it.stop()));
  });

  const start = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({
        provide: CapacitorConfigProvider,
        use: MemoryCapacitorConfigProvider,
      })
      .with({ provide: ShareProvider, use: MemoryShareProvider })
      .with({ provide: NativeSession, use: FakeSession })
      .with({ provide: FileSources, use: NativeFileSources });
    const config = alepha.inject(MemoryCapacitorConfigProvider);
    config.config = {
      appId: "app.example",
      variant: "production",
      scheme: "example",
      mode: "bundled",
      apiUrl: "https://api.example.app",
      env: {},
    };
    const files = alepha.inject(NativeFileSources);
    containers.push(alepha);
    await alepha.start();
    return { alepha, files, share: alepha.inject(MemoryShareProvider) };
  };

  const bearerOf = (call: number) =>
    new Headers(fetched.mock.calls[call][1]?.headers).get("authorization");

  it("shows a stored file from memory, its token in a header and never in a URL", async () => {
    const { alepha } = await start();
    const { getByTestId } = render(
      <AlephaContext.Provider value={alepha}>
        <Picture url="/api/files/one" />
      </AlephaContext.Provider>,
    );
    expect(getByTestId("picture").getAttribute("src")).toBeNull();

    await waitFor(() =>
      expect(getByTestId("picture").getAttribute("src")).toBe("blob:file-1"),
    );
    expect(fetched.mock.calls[0][0]).toBe(
      "https://api.example.app/api/files/one",
    );
    expect(bearerOf(0)).toBe("Bearer ada-token");
  });

  it("leaves any other URL to the WebView, without the token", async () => {
    const { files } = await start();
    for (const url of [
      "https://elsewhere.example/api/files/one",
      "/assets/logo.png",
      "blob:https://localhost/1",
      "data:image/png;base64,AAAA",
      "//elsewhere.example/api/files/one",
    ]) {
      expect(files.direct(url)).toBe(url);
      await files.fetch(url);
      expect(bearerOf(fetched.mock.calls.length - 1)).toBeNull();
    }
  });

  it("loads a file once however many elements show it, and lets the oldest go", async () => {
    const { files } = await start();
    files.idleLimit = 1;
    expect(await files.acquire("/api/files/one#t=0.1")).toBe(
      "blob:file-1#t=0.1",
    );
    expect(await files.acquire("/api/files/one")).toBe("blob:file-1");
    expect(fetched).toHaveBeenCalledTimes(1);

    await files.acquire("/api/files/two");
    files.release("/api/files/two");
    files.release("/api/files/one");
    expect(revoked).toEqual([]);

    files.release("/api/files/one#t=0.1");
    await waitFor(() => expect(revoked).toEqual(["blob:file-2"]));
  });

  it("drops every file on sign-out", async () => {
    const { alepha, files } = await start();
    await files.acquire("/api/files/one");
    await alepha.events.emit("react:auth:logout:before", {});
    await waitFor(() => expect(revoked).toEqual(["blob:file-1"]));
  });

  it("asks again for a file that failed, and gives the element its own URL to fail on", async () => {
    const { alepha, files } = await start();
    status = 404;
    const { getByTestId } = render(
      <AlephaContext.Provider value={alepha}>
        <Picture url="/api/files/gone" />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(getByTestId("picture").getAttribute("src")).toBe(
        "/api/files/gone",
      ),
    );
    status = 200;
    expect(await files.acquire("/api/files/gone")).toBe("blob:file-1");
  });

  it("offers the file a link points at, by its name", async () => {
    const { share } = await start();
    const { getByText } = render(
      <>
        <a href="/api/files/one" title="report.pdf">
          titled
        </a>
        <a href="/api/files/two">untitled</a>
        <a href="/acme/quests">page</a>
        <a href="/api/files/three" onClick={(e) => e.preventDefault()}>
          handled
        </a>
        <a href="blob:made" download="export.csv">
          made
        </a>
      </>,
    );
    expect(fireEvent.click(getByText("titled"))).toBe(false);
    await waitFor(() => expect(share.shared).toHaveLength(1));
    fireEvent.click(getByText("untitled"));
    await waitFor(() => expect(share.shared).toHaveLength(2));
    fireEvent.click(getByText("made"));
    await waitFor(() => expect(share.shared).toHaveLength(3));
    fireEvent.click(getByText("page"));
    fireEvent.click(getByText("handled"));

    expect(share.shared.map((it) => it.name)).toEqual([
      "report.pdf",
      "two.pdf",
      "export.csv",
    ]);
    expect(fetched).toHaveBeenCalledTimes(3);
  });
});
