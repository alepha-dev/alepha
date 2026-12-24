import { Alepha, type ZType, z } from "alepha";
import { afterEach, describe, it, vi } from "vitest";

import { $action, ServerProvider } from "../index.ts";

/**
 * A declared response is encoded by its schema whatever wraps it: optional,
 * nullable, a union, a tuple. An undeclared field never leaves (#Q6305).
 */
describe("Wrapped JSON responses", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  /**
   * What an action answers over HTTP when its handler returns `value`.
   */
  const answer = async (
    response: ZType,
    value: unknown,
    env: Record<string, string> = {},
  ) => {
    class App {
      get = $action({
        method: "GET",
        path: "/get",
        schema: { response },
        handler: (): any => value,
      });
    }
    alepha = Alepha.create({
      env: { SERVER_PORT: 0, LOG_LEVEL: "silent", ...env },
    }).with(App);
    await alepha.start();
    const app = alepha.inject(App);
    local = async () => app.get.run({});
    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/get`,
    );
    return {
      status: res.status,
      type: res.headers.get("content-type"),
      text: await res.text(),
    };
  };

  /**
   * What the last {@link answer}'s action returns to a call in its process.
   */
  let local: () => Promise<unknown>;

  const a = () => z.object({ a: z.text() });
  const b = () => z.object({ b: z.text() });

  const kinds: Array<[string, () => ZType, unknown, string]> = [
    ["optional", () => a().optional(), { a: "x", zz: 1 }, '{"a":"x"}'],
    ["nullable", () => a().nullable(), { a: "x", zz: 1 }, '{"a":"x"}'],
    [
      "nullable and optional",
      () => a().nullable().optional(),
      { a: "x", zz: 1 },
      '{"a":"x"}',
    ],
    ["union", () => z.union([a(), b()]), { b: "x", zz: 1 }, '{"b":"x"}'],
    [
      "tuple",
      () => z.tuple([a(), z.integer()]),
      [{ a: "x", zz: 1 }, 2],
      '[{"a":"x"},2]',
    ],
    [
      "optional array",
      () => z.array(a()).optional(),
      [{ a: "x", zz: 1 }],
      '[{"a":"x"}]',
    ],
  ];

  for (const [name, schema, value, text] of kinds) {
    for (const mode of ["test", "production"]) {
      it(`drops an undeclared field from a response that is ${name} (${mode})`, async ({
        expect,
      }) => {
        const res = await answer(schema(), value, { NODE_ENV: mode });

        expect(res).toEqual({ status: 200, type: "application/json", text });
      });
    }

    it(`refuses a value its schema does not match (${name})`, async ({
      expect,
    }) => {
      const res = await answer(schema(), { a: 1, secret: "hash" });

      expect(res.status).toBe(500);
      expect(res.text).not.toContain("hash");
    });
  }

  it("answers 204 for undefined and null", async ({ expect }) => {
    for (const schema of [
      a().optional(),
      a().nullable(),
      z.union([a(), z.null()]),
      z.file().optional(),
      z.file().nullable(),
    ]) {
      for (const value of [undefined, null]) {
        const res = await answer(schema, value);
        expect(res).toEqual({ status: 204, type: null, text: "" });
        await alepha?.stop();
      }
    }
  });

  it("still refuses a required file that is missing", async ({ expect }) => {
    const res = await answer(z.file(), undefined);

    expect(res.status).toBe(500);
  });

  it("answers a scalar as text", async ({ expect }) => {
    const text = await answer(z.text().optional(), "x");
    expect(text).toEqual({ status: 200, type: "text/plain", text: "x" });
    await alepha?.stop();

    const union = await answer(z.union([a(), z.text()]), "x");
    expect(union).toEqual({ status: 200, type: "text/plain", text: "x" });
    await alepha?.stop();

    const number = await answer(z.integer().nullable(), 3);
    expect(number).toEqual({ status: 200, type: "text/plain", text: "3" });
  });

  it("answers a stream, bytes and an optional file with their bytes", async ({
    expect,
  }) => {
    const stream = await answer(
      z.stream().optional(),
      new Blob(["bytes"]).stream(),
    );
    expect(stream).toEqual({
      status: 200,
      type: "application/octet-stream",
      text: "bytes",
    });
    await alepha?.stop();

    const bytes = await answer(z.any(), new TextEncoder().encode("bytes"));
    expect(bytes.text).toBe("bytes");
    await alepha?.stop();

    const file = await answer(
      z.file().optional(),
      new File(["bytes"], "a.csv", { type: "text/csv" }),
    );
    expect(file).toEqual({ status: 200, type: "text/csv", text: "bytes" });
  });

  /**
   * `z.file()` and `z.stream()` accept any value, so a union would match one
   * first (#Q6308).
   */
  describe("a union with a file", () => {
    const file = () => new File(["bytes"], "a.csv", { type: "text/csv" });

    const unions: Array<[string, () => ZType]> = [
      ["a file first", () => z.union([z.file(), a()])],
      ["a file last", () => z.union([a(), z.file()])],
      ["a stream", () => z.union([z.stream(), a()])],
      ["an optional union", () => z.union([z.file(), a()]).optional()],
      ["a nested union", () => z.union([z.union([z.file(), a()]), b()])],
      ["an optional file", () => z.union([z.file().optional(), a()])],
    ];

    for (const [name, schema] of unions) {
      it(`drops an undeclared field of its object, over HTTP and in a local call (${name})`, async ({
        expect,
      }) => {
        const value = { a: "x", zz: 1 };
        for (const mode of ["test", "production"]) {
          expect(await answer(schema(), value, { NODE_ENV: mode })).toEqual({
            status: 200,
            type: "application/json",
            text: '{"a":"x"}',
          });
          expect(await local()).toEqual({ a: "x" });
          await alepha?.stop();
        }
      });

      it(`answers a returned file with its bytes, type and name (${name})`, async ({
        expect,
      }) => {
        const sent = file();
        expect(await answer(schema(), sent)).toEqual({
          status: 200,
          type: "text/csv",
          text: "bytes",
        });
        const ended: boolean[] = [];
        alepha!.events.on("server:response:end", (it) => {
          ended.push(it.file);
        });
        const res = await fetch(
          `${alepha!.inject(ServerProvider).hostname}/api/get`,
        );
        await res.arrayBuffer();
        await vi.waitFor(() => expect(ended).toEqual([true]));
        expect(res.headers.get("content-disposition")).toBe(
          'attachment; filename="a.csv"',
        );
        expect(res.headers.get("content-length")).toBe("5");
        expect(await local()).toBe(sent);
      });
    }

    it("refuses an object none of its other members matches", async ({
      expect,
    }) => {
      for (const schema of [
        z.union([z.file(), a()]),
        z.union([z.file(), z.stream()]),
      ]) {
        const res = await answer(schema, { b: "x", secret: "hash" });
        expect(res.status).toBe(500);
        expect(res.text).not.toContain("hash");
        await expect(local()).rejects.toThrow();
        await alepha?.stop();
      }
    });

    it("still answers bytes, a stream, and nothing where it may", async ({
      expect,
    }) => {
      const bytes = new TextEncoder().encode("bytes");
      const sent = await answer(z.union([z.file(), a()]), bytes);
      expect(sent.text).toBe("bytes");
      expect(await local()).toBe(bytes);
      await alepha?.stop();

      const stream = await answer(
        z.union([z.stream(), a()]),
        new Blob(["bytes"]).stream(),
      );
      expect(stream.text).toBe("bytes");
      await alepha?.stop();

      const nothing = await answer(z.union([z.file(), a()]).optional(), null);
      expect(nothing.status).toBe(204);
    });
  });
});
