import { afterEach, describe, expect, it } from "bun:test";

import { $inject, Alepha } from "alepha";

import {
  $route,
  HttpClient,
  MemoryHttpClient,
  ServerProvider,
} from "../index.ts";

describe("MemoryHttpClient (bun)", () => {
  let alepha: Alepha;

  afterEach(async () => {
    await alepha?.stop().catch(() => {});
  });

  it("lets a call to the app's own server through, on its random port, and refuses any other (#Q6737)", async () => {
    class App {
      http = $inject(HttpClient);
      hello = $route({ path: "/hello", handler: () => "own" });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with({
      provide: HttpClient,
      use: MemoryHttpClient,
    });
    alepha.with(App);
    await alepha.start();
    const app = alepha.inject(App);
    const port = Number(new URL(alepha.inject(ServerProvider).hostname).port);
    expect(port).not.toBe(Number(alepha.env.SERVER_PORT ?? 3000));

    const res = await app.http.fetch(`http://localhost:${port}/hello`);
    expect(res.data as unknown).toBe("own");

    await expect(
      app.http.fetch(`http://localhost:${port + 1}/hello`),
    ).rejects.toThrow("no route for GET");
    await expect(app.http.fetch("https://example.com/hello")).rejects.toThrow(
      "no route for GET",
    );
  });

  it("refuses the default port while the app does not listen yet", async () => {
    class App {
      http = $inject(HttpClient);
      hello = $route({ path: "/hello", handler: () => "own" });
    }
    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with({
      provide: HttpClient,
      use: MemoryHttpClient,
    });
    const { http } = alepha.inject(App);

    await expect(http.fetch("http://localhost:3000/hello")).rejects.toThrow(
      "no route for GET",
    );
  });
});
