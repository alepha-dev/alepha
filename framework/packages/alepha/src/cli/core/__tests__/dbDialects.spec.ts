import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { CloudflareAdapter } from "../../infra-lib/adapters/CloudflareAdapter.ts";
import type { InfraContext } from "../../infra-lib/adapters/InfraAdapter.ts";
import { dbOptions } from "../atoms/dbOptions.ts";
import { ViteUtils } from "../services/ViteUtils.ts";

class TestCloudflareAdapter extends CloudflareAdapter {
  public testKeptDialects(ctx: InfraContext<any>) {
    return this.keptDialects(ctx);
  }
}

/**
 * `db.dialects` leaves `alepha.config.ts` two ways: baked into the server
 * bundle for the start guard, and read by `alepha deploy` on Cloudflare.
 */
describe("db.dialects outside the CLI config", () => {
  it("bakes the declared list as __ALEPHA_DB_DIALECTS__, and nothing otherwise", ({
    expect,
  }) => {
    const utils = Alepha.create().inject(ViteUtils);

    expect(
      utils.dialectsDefine({ dialects: ["postgres", "sqlite", "postgres"] }),
    ).toEqual({
      __ALEPHA_DB_DIALECTS__: JSON.stringify(
        JSON.stringify(["sqlite", "postgres"]),
      ),
    });
    expect(utils.dialectsDefine({})).toEqual({});
  });

  it("gives alepha deploy on Cloudflare the config's list", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.set(dbOptions, { dialects: ["postgres"] });
    const adapter = alepha.inject(TestCloudflareAdapter);

    expect(
      await adapter.testKeptDialects({ root: "/nowhere" } as never),
    ).toEqual(["postgres"]);
  });
});
