import { Alepha, z } from "alepha";
import {
  $action,
  HttpError,
  PayloadTooLargeError,
  ServerBodyParserProvider,
} from "alepha/server";
import { describe, it } from "vitest";

describe("PayloadTooLargeError", () => {
  it("defaults to status 413 and rehydrates via HttpError.fromJSON", ({
    expect,
  }) => {
    const err = new PayloadTooLargeError();
    expect(err).toBeInstanceOf(PayloadTooLargeError);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(413);
    expect(err.name).toBe("PAYLOAD_TOO_LARGE");
    expect(err.message).toBe("Payload too large");

    const rebuilt = HttpError.fromJSON(HttpError.toJSON(err));
    expect(rebuilt).toBeInstanceOf(PayloadTooLargeError);
    expect(rebuilt.status).toBe(413);
  });

  it("is thrown by ServerBodyParserProvider and rebuilt by $action.fetch", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.inject(ServerBodyParserProvider);

    class App {
      upload = $action({
        method: "POST",
        path: "/upload",
        schema: {
          body: z.object({ message: z.string() }),
          response: z.object({ ok: z.boolean() }),
        },
        handler: () => ({ ok: true }),
      });
    }

    const app = alepha.inject(App);
    await alepha.start();

    const error = await app.upload
      .fetch({ body: { message: "A".repeat(200_000) } })
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(error).toBeInstanceOf(PayloadTooLargeError);
    expect((error as PayloadTooLargeError).status).toBe(413);
    expect((error as PayloadTooLargeError).message).toBe(
      "Request body size limit exceeded",
    );
  });
});
