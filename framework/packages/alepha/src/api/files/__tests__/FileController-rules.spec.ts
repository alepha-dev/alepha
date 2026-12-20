import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { FileStorageProvider, MemoryFileStorageProvider } from "alepha/bucket";
import { JwtProvider, SecurityProvider } from "alepha/security";
import { ServerProvider, serverRulesOptions } from "alepha/server";
import { describe, it } from "vitest";

import { AlephaApiFiles, FileService } from "../index.ts";

const BOUNDARY = "----alepha-upload";

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * `POST /api/files` reads its `z.stream()` body inside the handler, so the
 * handler's clock includes the client's transfer: it declares its own
 * `request.slow-action` limit (#Q5786).
 */
describe("FileController.uploadFile runtime rules (#Q5786)", () => {
  it("raises no request.slow-action for a streamed upload slower than 1 s", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: {
        SERVER_PORT: 0,
        SERVER_HOST: "127.0.0.1",
        DATABASE_URL: "sqlite://:memory:",
        LOG_LEVEL: "error",
      },
    })
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaApiFiles);
    const violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    await alepha.start();

    const realm = alepha.inject(SecurityProvider).getRealms()[0]?.name;
    const jwt = alepha.inject(JwtProvider);
    const token = await jwt.create(
      { sub: "00000000-0000-0000-0000-000000000001", roles: ["admin"] },
      realm,
      {
        header: { typ: jwt.accessTokenTyp },
      },
    );

    // The body's first half goes at once, the rest after a pause: the
    // handler is already running while the client is still sending.
    const encoder = new TextEncoder();
    const parts = [
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello `,
      `world\r\n--${BOUNDARY}--\r\n`,
    ];
    let index = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (index >= parts.length) {
          controller.close();
          return;
        }
        if (index > 0) {
          await sleep(1_100);
        }
        controller.enqueue(encoder.encode(parts[index++]));
      },
    });

    const started = performance.now();
    const response = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/files`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        },
        body,
        duplex: "half",
      } as RequestInit,
    );
    expect(response.status).toBe(200);
    expect(performance.now() - started).toBeGreaterThan(1_000);
    const file = (await response.json()) as { id: string };
    expect(
      await alepha.inject(FileService).fileRepository.findById(file.id),
    ).toBeTruthy();

    // The default limit (1 s) would have caught it; the action's own does not.
    expect(
      alepha.store.get(serverRulesOptions)["request.slow-action"].limit,
    ).toBe(1_000);
    violations.expectNone("request.slow-action");
    await alepha.stop();
  });
});
