import { Alepha } from "alepha";
import { HttpClient } from "alepha/server";
import { describe, expect, it } from "vitest";

import { SigilSinkProvider } from "../SigilSinkProvider.ts";

class RecordingHttpClient extends HttpClient {
  public calls: Array<{ url: string; body: any }> = [];

  async fetch(url: string, opts: any): Promise<any> {
    this.calls.push({ url, body: opts?.body });
    return { data: {}, status: 204 };
  }
}

const make = () =>
  Alepha.create({
    env: {
      NODE_ENV: "production",
      APP_SECRET: "test-secret",
      SERVER_PORT: 0,
      SIGIL_SINK: "https://sigil.example.com/",
      SIGIL_KEY: "tk_secret",
      SIGIL_SALT: "salt_secret",
    },
  }).with({ provide: HttpClient, use: RecordingHttpClient });

const sentEnvelopes = (http: RecordingHttpClient) =>
  http.calls
    .filter((c) => c.url.endsWith("/sigils/ingest"))
    .map((c) => JSON.parse(c.body));

const views = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ path: `/p${from + i}` }));

describe("SigilSinkProvider overflow", () => {
  it("carries the over-cap remainder into the next batch instead of dropping it", async () => {
    // The regression guard for a silent data loss: this used to `slice` to the
    // cap and then clear everything, so 60 views in one call sent 50 and lost
    // 10 with no log. Reachable on Node, where a batch spans requests.
    const alepha = make();
    const provider = alepha.inject(SigilSinkProvider);
    const http = alepha.inject(HttpClient) as RecordingHttpClient;
    await alepha.start();

    // One call past the cap. `ingest` flushes inline once `isDue` sees the cap.
    await provider.ingest({ views: views(60) });

    const first = sentEnvelopes(http);
    expect(first).toHaveLength(1);
    expect(first[0].views).toHaveLength(50);

    // The remaining 10 are still held, not gone.
    await provider.flush();

    const all = sentEnvelopes(http);
    expect(all).toHaveLength(2);
    expect(all[1].views).toHaveLength(10);

    // Nothing was lost and nothing was duplicated.
    const paths = all.flatMap((e) => e.views.map((v: any) => v.path));
    expect(new Set(paths).size).toBe(60);
  });

  it("keeps the visitor stamp on the remainder", async () => {
    const alepha = make();
    const provider = alepha.inject(SigilSinkProvider);
    const http = alepha.inject(HttpClient) as RecordingHttpClient;
    await alepha.start();

    await provider.ingest(
      { views: views(60) },
      { country: "FR", visitor: "vhash" },
    );
    await provider.flush();

    const all = sentEnvelopes(http);
    expect(all).toHaveLength(2);
    // The second envelope describes the same visitor as the first — dropping
    // the stamp with the batch would under-count uniques for exactly the
    // visitors busy enough to overflow a cap.
    expect(all[1].visitor).toBe("vhash");
    expect(all[1].country).toBe("FR");
  });

  it("drains fully when nothing is over the cap", async () => {
    const alepha = make();
    const provider = alepha.inject(SigilSinkProvider);
    const http = alepha.inject(HttpClient) as RecordingHttpClient;
    await alepha.start();

    await provider.ingest({ views: views(3) });
    await provider.flush();
    await provider.flush();

    expect(sentEnvelopes(http)).toHaveLength(1);
  });

  it("serializes concurrent ingest() and flush() calls including over-cap remainders (#Q5611)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];

    class GatedHttpClient extends HttpClient {
      public calls: Array<{ url: string; body: any }> = [];

      async fetch(url: string, opts: any): Promise<any> {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        this.calls.push({ url, body: opts?.body });
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
        inFlight -= 1;
        return { data: {}, status: 204 };
      }
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
        SIGIL_SINK: "https://sigil.example.com/",
        SIGIL_KEY: "tk_secret",
        SIGIL_SALT: "salt_secret",
      },
    }).with({ provide: HttpClient, use: GatedHttpClient });
    const provider = alepha.inject(SigilSinkProvider);
    const http = alepha.inject(HttpClient) as GatedHttpClient;
    await alepha.start();

    // First ingest exceeds the 50-view cap, leaving a 10-view remainder whose
    // `oldestPendingAt` stays due. While its deliver() is still in flight,
    // concurrent ingest() calls must NOT start overlapping deliver() runs.
    const firstIngest = provider.ingest({ views: views(60, 0) });
    expect(gates).toHaveLength(1);

    await provider.ingest({ views: views(5, 60) });
    await provider.ingest({ views: views(5, 65) });
    expect(gates).toHaveLength(1);
    expect(maxInFlight).toBe(1);

    // Concurrent explicit flush() calls also wait their turn instead of
    // overlapping the active deliver(), and a third waiter stays pending until
    // the second delivery finishes rather than returning once pending is empty.
    let thirdSettled = false;
    const secondFlush = provider.flush();
    const thirdFlush = (async () => {
      await provider.flush();
      thirdSettled = true;
    })();
    expect(gates).toHaveLength(1);

    // Release the first deliver(); the queued flush() takes the remaining 20
    // views next, and the third flush() waits for that delivery to settle.
    gates.shift()!();
    await firstIngest;
    expect(gates).toHaveLength(1);
    expect(maxInFlight).toBe(1);
    await Promise.resolve();
    expect(thirdSettled).toBe(false);

    gates.shift()!();
    await Promise.all([secondFlush, thirdFlush]);
    expect(thirdSettled).toBe(true);

    expect(maxInFlight).toBe(1);
    const all = sentEnvelopes(http as unknown as RecordingHttpClient);
    expect(all).toHaveLength(2);
    expect(all[0].views).toHaveLength(50);
    expect(all[1].views).toHaveLength(20);
    const paths = all.flatMap((e) => e.views.map((v: any) => v.path));
    expect(new Set(paths).size).toBe(70);
  });
});
