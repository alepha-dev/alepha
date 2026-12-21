import { Alepha } from "alepha";
import { $action, AlephaServer, ServerProvider } from "alepha/server";
import { afterEach, describe, expect, it } from "vitest";

import { LoreMobileApi } from "./LoreMobileApi.ts";

class Api {
  quests = $action({ method: "GET", path: "/quests", handler: () => "quests" });
}

describe("LoreMobileApi", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
  });

  const start = async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaServer)
      .with(LoreMobileApi)
      .with(Api);
    await alepha.start();
    return alepha.inject(ServerProvider).hostname;
  };

  it("answers the app's two origins and no other, never with credentials", async () => {
    const host = await start();
    const ask = async (origin: string, method = "GET") => {
      const { headers } = await fetch(`${host}/api/quests`, {
        method,
        headers: {
          origin,
          ...(method === "OPTIONS" && {
            "access-control-request-method": "GET",
            "access-control-request-headers": "authorization",
          }),
        },
      });
      expect(headers.get("access-control-allow-credentials")).toBeNull();
      return headers.get("access-control-allow-origin");
    };

    for (const origin of ["capacitor://localhost", "https://localhost"]) {
      expect(await ask(origin)).toBe(origin);
      expect(await ask(origin, "OPTIONS")).toBe(origin);
    }
    for (const origin of [
      "https://evil.example",
      "http://localhost",
      "https://localhost:8443",
      "null",
    ]) {
      expect(await ask(origin)).toBeNull();
      expect(await ask(origin, "OPTIONS")).toBeNull();
    }
  });
});
