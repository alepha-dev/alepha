import {
  Alepha,
  MIDDLEWARE_PROTECTED,
  MIDDLEWARE_RESPONSES,
  type Middleware,
  z,
} from "alepha";
import { OPTIONS } from "alepha/internal";
import { $action, ServerProvider } from "alepha/server";
import { describe, expect, it } from "vitest";

import { $swagger, ServerSwaggerProvider } from "../index.ts";
import type { SwaggerPrimitiveOptions } from "../primitives/$swagger.ts";

// -------------------------------------------------------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------------------------------------------------------

const fakeSecure = (): Middleware => {
  const mw: Middleware = ((handler: any) => handler) as Middleware;
  // The capability flag is what the generator reads, never the name.
  mw[OPTIONS] = {
    name: "$secure",
    meta: { [MIDDLEWARE_PROTECTED]: "true", [MIDDLEWARE_RESPONSES]: "401" },
  };
  return mw;
};

const doc = (app: Alepha, options: SwaggerPrimitiveOptions = {}) => {
  return app.inject(ServerSwaggerProvider).generateSwaggerDoc(options);
};

// -------------------------------------------------------------------------------------------------------------------------
// Fixtures
// -------------------------------------------------------------------------------------------------------------------------

class App {
  internal = $action({
    path: "/internal",
    method: "GET",
    hide: true,
    schema: {
      response: z.object({
        message: z.text(),
      }),
    },
    handler: async () => {
      return {
        message: "Hello world",
      };
    },
  });

  api = $action({
    path: "/api",
    method: "GET",
    hide: true,
    schema: {
      response: z.object({
        message: z.text(),
      }),
    },
    handler: async () => {
      return {
        message: "Hello world",
      };
    },
  });

  text = $action({
    path: "/text",
    method: "GET",
    schema: {
      response: z.text(),
    },
    handler: async () => {
      return "Hello world";
    },
  });

  hello = $action({
    method: "POST",
    path: "/hello/:name",
    name: "hello",
    description: "Hello world",
    group: "app",
    schema: {
      params: z.object({
        name: z.text(),
      }),
      query: z.object({
        age: z.number().optional(),
      }),
      body: z.object({
        name: z.text(),
      }),
      response: z
        .object({
          message: z.text(),
        })
        .meta({ title: "HelloResponse" })
        .describe("Hello response"),
    },
    handler: async (req) => {
      return {
        message: `Hello ${req.body.name}`,
      };
    },
  });

  docs = $swagger({
    info: {
      title: "My API",
      version: "1.0.0",
    },
  });
}

const alepha = Alepha.create().with(App);

// -------------------------------------------------------------------------------------------------------------------------
// Tests: the document generated from actions
// -------------------------------------------------------------------------------------------------------------------------

describe("$swagger", () => {
  it("should generate OpenAPI spec from actions", () => {
    const swagger = alepha.inject(ServerSwaggerProvider).json;

    expect(swagger).toMatchObject({
      openapi: "3.0.0",
      info: {
        title: "My API",
        version: "1.0.0",
      },
      servers: expect.any(Array),
      paths: {
        "/api/hello/{name}": {
          post: {
            operationId: "hello",
            parameters: [
              {
                in: "query",
                name: "age",
                required: false,
                schema: {
                  type: "number",
                },
              },
              {
                in: "path",
                name: "name",
                required: true,
                schema: {
                  maxLength: 255,
                  type: "string",
                },
              },
            ],
            description: "Hello world",
            tags: ["app"],
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {
                    schema: {
                      $ref: "#/components/schemas/HelloResponse",
                    },
                  },
                },
              },
              "400": {
                description: "Bad Request",
              },
            },
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    additionalProperties: false,
                    type: "object",
                    properties: {
                      name: {
                        maxLength: 255,
                        type: "string",
                      },
                    },
                    required: ["name"],
                  },
                },
              },
            },
          },
        },
        "/api/text": {
          get: {
            operationId: "text",
            responses: {
              "200": {
                content: {
                  "text/plain": {
                    schema: {
                      maxLength: 255,
                      type: "string",
                    },
                  },
                },
                description: "OK",
              },
            },
            tags: ["App"],
          },
        },
      },
      components: {
        schemas: {
          HelloResponse: {
            additionalProperties: false,
            description: "Hello response",
            properties: {
              message: {
                maxLength: 255,
                type: "string",
              },
            },
            required: ["message"],
            title: "HelloResponse",
            type: "object",
          },
        },
      },
    });
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: security detection
// -------------------------------------------------------------------------------------------------------------------------

describe("security", () => {
  it("should add bearerAuth and 401 for secured actions", () => {
    class SecuredApp {
      secured = $action({
        path: "/secured",
        method: "GET",
        use: [fakeSecure()],
        schema: {
          response: z.object({ ok: z.boolean() }),
        },
        handler: async () => ({ ok: true }),
      });
    }

    const app = Alepha.create().with(SecuredApp);
    const json = doc(app);
    const op = json.paths["/api/secured"].get;

    expect(op.security).toEqual([{ bearerAuth: [] }]);
    expect(op.responses["401"]).toEqual({ description: "Unauthorized" });
    expect(json.components?.securitySchemes).toEqual({
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description:
          "Enter a JWT token or API key. Both are accepted as Bearer tokens.",
      },
    });
  });

  it("should not add security for unsecured actions", () => {
    class UnsecuredApp {
      open = $action({
        path: "/open",
        method: "GET",
        schema: {
          response: z.object({ ok: z.boolean() }),
        },
        handler: async () => ({ ok: true }),
      });
    }

    const app = Alepha.create().with(UnsecuredApp);
    const json = doc(app);
    const op = json.paths["/api/open"].get;

    expect(op.security).toBeUndefined();
    expect(op.responses["401"]).toBeUndefined();
    expect(json.components?.securitySchemes).toBeUndefined();
  });

  it("should add securitySchemes when at least one action is secured", () => {
    class MixedApp {
      open = $action({
        path: "/open",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
      secured = $action({
        path: "/secured",
        method: "GET",
        use: [fakeSecure()],
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(MixedApp);
    const json = doc(app);

    expect(json.paths["/api/open"].get.security).toBeUndefined();
    expect(json.paths["/api/secured"].get.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(json.components?.securitySchemes).toBeDefined();
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: query parameter required
// -------------------------------------------------------------------------------------------------------------------------

describe("query parameters", () => {
  it("should mark required query params as required", () => {
    class QueryApp {
      search = $action({
        path: "/search",
        method: "GET",
        schema: {
          query: z.object({
            q: z.text(),
            page: z.number().optional(),
          }),
          response: z.object({ results: z.array(z.text()) }),
        },
        handler: async () => ({ results: [] }),
      });
    }

    const app = Alepha.create().with(QueryApp);
    const json = doc(app);
    const params = json.paths["/api/search"].get.parameters;

    const qParam = params.find((p: any) => p.name === "q");
    const pageParam = params.find((p: any) => p.name === "page");

    expect(qParam.required).toBe(true);
    expect(pageParam.required).toBe(false);
  });

  it("should mark all query params as required when none are optional", () => {
    class StrictQueryApp {
      fetch = $action({
        path: "/fetchItems",
        method: "GET",
        name: "fetchItems",
        schema: {
          query: z.object({
            id: z.text(),
            type: z.text(),
          }),
          response: z.object({ ok: z.boolean() }),
        },
        handler: async () => ({ ok: true }),
      });
    }

    const app = Alepha.create().with(StrictQueryApp);
    const json = doc(app);
    const params = json.paths["/api/fetchItems"].get.parameters;

    for (const p of params) {
      expect(p.required).toBe(true);
    }
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: error responses (400)
// -------------------------------------------------------------------------------------------------------------------------

describe("error responses", () => {
  it("should add 400 for actions with body", () => {
    class BodyApp {
      create = $action({
        method: "POST",
        path: "/create",
        schema: {
          body: z.object({ name: z.text() }),
          response: z.object({ id: z.text() }),
        },
        handler: async () => ({ id: "1" }),
      });
    }

    const app = Alepha.create().with(BodyApp);
    const json = doc(app);
    const op = json.paths["/api/create"].post;

    expect(op.responses["400"]).toEqual({ description: "Bad Request" });
  });

  it("should add 400 for actions with query params", () => {
    class QueryApp {
      search = $action({
        path: "/search",
        method: "GET",
        schema: {
          query: z.object({ q: z.text() }),
          response: z.text(),
        },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(QueryApp);
    const json = doc(app);
    const op = json.paths["/api/search"].get;

    expect(op.responses["400"]).toEqual({ description: "Bad Request" });
  });

  it("should add 400 for actions with path params", () => {
    class ParamsApp {
      getById = $action({
        method: "GET",
        path: "/items/:id",
        schema: {
          params: z.object({ id: z.text() }),
          response: z.object({ name: z.text() }),
        },
        handler: async () => ({ name: "item" }),
      });
    }

    const app = Alepha.create().with(ParamsApp);
    const json = doc(app);
    const op = json.paths["/api/items/{id}"].get;

    expect(op.responses["400"]).toEqual({ description: "Bad Request" });
  });

  it("should not add 400 for actions without validation", () => {
    class NoValidationApp {
      ping = $action({
        path: "/ping",
        method: "GET",
        schema: {
          response: z.text(),
        },
        handler: async () => "pong",
      });
    }

    const app = Alepha.create().with(NoValidationApp);
    const json = doc(app);
    const op = json.paths["/api/ping"].get;

    expect(op.responses["400"]).toBeUndefined();
  });

  it("should add both 400 and 401 for secured actions with body", () => {
    class SecuredBodyApp {
      create = $action({
        method: "POST",
        path: "/create",
        use: [fakeSecure()],
        schema: {
          body: z.object({ name: z.text() }),
          response: z.object({ id: z.text() }),
        },
        handler: async () => ({ id: "1" }),
      });
    }

    const app = Alepha.create().with(SecuredBodyApp);
    const json = doc(app);
    const op = json.paths["/api/create"].post;

    expect(op.responses["400"]).toEqual({ description: "Bad Request" });
    expect(op.responses["401"]).toEqual({ description: "Unauthorized" });
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: response types
// -------------------------------------------------------------------------------------------------------------------------

describe("response types", () => {
  /**
   * The responses of an action, documented and as the router answers them.
   */
  const answersOf = async (response: any, ...values: unknown[]) => {
    const app = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0 },
    });
    class TestApp {
      get = $action({
        path: "/get",
        method: "GET",
        schema: { response },
        handler: async () => values.shift() as any,
      });
    }
    app.with(TestApp);
    const json = doc(app);
    await app.start();
    const served: Array<string | null> = [];
    const calls = values.length;
    for (let i = 0; i < calls; i++) {
      const res = await fetch(`${app.inject(ServerProvider).hostname}/api/get`);
      await res.arrayBuffer();
      served.push(res.status === 204 ? "204" : res.headers.get("content-type"));
    }
    await app.stop();
    return { served, responses: json.paths["/api/get"].get.responses };
  };

  const item = () => z.object({ a: z.text() }).meta({ title: "Item" });
  const itemRef = { $ref: "#/components/schemas/Item" };

  it("documents an enum and a literal as text/plain", async () => {
    const { served, responses } = await answersOf(z.enum(["a", "b"]), "a");
    expect(served).toEqual(["text/plain"]);
    expect(responses["200"].content).toEqual({
      "text/plain": { schema: { type: "string", enum: ["a", "b"] } },
    });

    const literal = await answersOf(z.literal("on"), "on");
    expect(literal.served).toEqual(["text/plain"]);
    expect(Object.keys(literal.responses["200"].content!)).toEqual([
      "text/plain",
    ]);

    const nothing = await answersOf(z.literal(null), null);
    expect(nothing.served).toEqual(["204"]);
    expect(Object.keys(nothing.responses)).toEqual(["204"]);
  });

  it("documents a union of objects as one application/json body", async () => {
    const { served, responses } = await answersOf(
      z.union([item(), z.object({ b: z.text() })]),
      { a: "x" },
    );
    expect(served).toEqual(["application/json"]);
    expect(Object.keys(responses)).toEqual(["200"]);
    expect(
      responses["200"].content!["application/json"].schema.anyOf,
    ).toHaveLength(2);
  });

  it("documents a union of an object, a text and null under each answer it gives", async () => {
    const { served, responses } = await answersOf(
      z.union([item(), z.text(), z.null()]),
      { a: "x" },
      "x",
      null,
    );
    expect(served).toEqual(["application/json", "text/plain", "204"]);
    expect(responses["200"].content!["application/json"]).toEqual({
      schema: itemRef,
    });
    expect(responses["200"].content!["text/plain"].schema.type).toBe("string");
    expect(responses["204"]).toEqual({ description: "No Content" });
  });

  it("documents an optional or a nullable response as its body and a 204", async () => {
    for (const wrapped of [
      item().optional(),
      item().nullable(),
      z.object({ a: z.text() }).nullable().optional().meta({ title: "Item" }),
      item()
        .nullable()
        .default(null as never),
    ]) {
      const { served, responses } = await answersOf(
        wrapped,
        { a: "x" },
        undefined,
      );
      expect(served).toEqual(["application/json", "204"]);
      expect(responses).toEqual({
        "200": {
          description: "OK",
          content: { "application/json": { schema: itemRef } },
        },
        "204": { description: "No Content" },
      });
    }
  });

  it("documents an optional or a nullable file as the file and a 204, and a required one as the file alone", async () => {
    const file = () =>
      new File(["x"], "a.bin", { type: "application/octet-stream" });
    const binary = { format: "binary" };
    for (const wrapped of [
      z.file().optional(),
      z.file().nullable(),
      z.file().nullable().optional(),
    ]) {
      const { served, responses } = await answersOf(
        wrapped,
        file(),
        undefined,
        null,
      );
      expect(served).toEqual(["application/octet-stream", "204", "204"]);
      expect(Object.keys(responses)).toEqual(["200", "204"]);
      expect(responses["200"].content).toEqual({
        "application/octet-stream": { schema: binary },
      });
      expect(responses["204"]).toEqual({ description: "No Content" });
    }

    // What the wrapper says of itself is said of the file, still binary.
    const described = await answersOf(
      z.file().optional().meta({ description: "The export" }),
    );
    expect(described.responses["200"].content).toEqual({
      "application/octet-stream": {
        schema: { ...binary, description: "The export" },
      },
    });

    const required = await answersOf(z.file(), file(), undefined);
    // The missing file is the router's 500, an error like any other.
    expect(required.served).toEqual([
      "application/octet-stream",
      "application/json",
    ]);
    expect(Object.keys(required.responses)).toEqual(["200"]);
    expect(required.responses["200"].content).toEqual({
      "application/octet-stream": { schema: binary },
    });
  });

  it("documents a stream as a binary application/octet-stream", async () => {
    const { served, responses } = await answersOf(
      z.stream(),
      new Blob(["x"]).stream(),
    );
    expect(served).toEqual(["application/octet-stream"]);
    expect(responses["200"].content).toEqual({
      "application/octet-stream": {
        schema: { type: "string", format: "binary" },
      },
    });
  });

  it("documents a tuple as application/json, and z.any() as a generic body", async () => {
    const tuple = await answersOf(z.tuple([z.text(), z.number()]), ["a", 1]);
    expect(tuple.served).toEqual(["application/json"]);
    expect(
      tuple.responses["200"].content!["application/json"].schema.type,
    ).toBe("array");

    const any = await answersOf(z.any(), { a: 1 });
    expect(any.served).toEqual(["application/json"]);
    expect(any.responses).toEqual({
      "200": {
        description: "OK",
        content: { "application/json": { schema: {} } },
      },
    });
  });

  it("should handle object response as application/json", () => {
    class ObjApp {
      get = $action({
        path: "/getObj",
        method: "GET",
        name: "getObj",
        schema: { response: z.object({ a: z.text() }) },
        handler: async () => ({ a: "b" }),
      });
    }

    const app = Alepha.create().with(ObjApp);
    const json = doc(app);
    const content = json.paths["/api/getObj"].get.responses["200"].content;

    expect(content["application/json"]).toBeDefined();
  });

  it("should handle array response as application/json", () => {
    class ArrayApp {
      list = $action({
        path: "/list",
        method: "GET",
        schema: { response: z.array(z.text()) },
        handler: async () => ["a"],
      });
    }

    const app = Alepha.create().with(ArrayApp);
    const json = doc(app);
    const content = json.paths["/api/list"].get.responses["200"].content;

    expect(content["application/json"]).toBeDefined();
  });

  it("should handle string response as text/plain", () => {
    class StrApp {
      getText = $action({
        path: "/getText",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(StrApp);
    const json = doc(app);
    const content = json.paths["/api/getText"].get.responses["200"].content;

    expect(content["text/plain"]).toBeDefined();
  });

  it("should handle number response as text/plain", () => {
    class NumApp {
      count = $action({
        path: "/count",
        method: "GET",
        schema: { response: z.number() as any },
        handler: async () => 42 as any,
      });
    }

    const app = Alepha.create().with(NumApp);
    const json = doc(app);
    const resp = json.paths["/api/count"].get.responses["200"];

    expect(resp.content["text/plain"]).toBeDefined();
    expect(resp.content["text/plain"].schema.type).toBe("number");
  });

  it("should handle integer response as text/plain", () => {
    class IntApp {
      countInt = $action({
        path: "/countInt",
        method: "GET",
        schema: { response: z.integer() as any },
        handler: async () => 42 as any,
      });
    }

    const app = Alepha.create().with(IntApp);
    const json = doc(app);
    const resp = json.paths["/api/countInt"].get.responses["200"];

    expect(resp.content["text/plain"]).toBeDefined();
    expect(resp.content["text/plain"].schema.type).toBe("integer");
  });

  it("should handle boolean response as text/plain", () => {
    class BoolApp {
      check = $action({
        path: "/check",
        method: "GET",
        schema: { response: z.boolean() as any },
        handler: async () => true as any,
      });
    }

    const app = Alepha.create().with(BoolApp);
    const json = doc(app);
    const resp = json.paths["/api/check"].get.responses["200"];

    expect(resp.content["text/plain"]).toBeDefined();
    expect(resp.content["text/plain"].schema.type).toBe("boolean");
  });

  it("should handle file response as application/octet-stream", () => {
    class FileApp {
      download = $action({
        path: "/download",
        method: "GET",
        schema: { response: z.file() as any },
        handler: async () => new Blob([]) as any,
      });
    }

    const app = Alepha.create().with(FileApp);
    const json = doc(app);
    const content = json.paths["/api/download"].get.responses["200"].content;

    expect(content["application/octet-stream"]).toBeDefined();
  });

  it("should return 204 for actions without response schema", () => {
    class NoResponseApp {
      fire = $action({
        path: "/fire",
        method: "GET",
        schema: {},
        handler: async () => {},
      });
    }

    const app = Alepha.create().with(NoResponseApp);
    const json = doc(app);
    const responses = json.paths["/api/fire"].get.responses;

    expect(responses["204"]).toBeDefined();
    expect(responses["204"].content).toBeUndefined();
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: hide and excludeTags
// -------------------------------------------------------------------------------------------------------------------------

describe("hide and excludeTags", () => {
  it("should exclude actions with hide: true", () => {
    class HideApp {
      visible = $action({
        path: "/visible",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
      hidden = $action({
        path: "/hidden",
        method: "GET",
        hide: true,
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(HideApp);
    const json = doc(app);

    expect(json.paths["/api/visible"]).toBeDefined();
    expect(json.paths["/api/hidden"]).toBeUndefined();
  });

  it("should exclude actions matching excludeTags", () => {
    class TagApp {
      pub = $action({
        path: "/pub",
        method: "GET",
        group: "public",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
      internal = $action({
        path: "/internal",
        method: "GET",
        group: "internal",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(TagApp);
    const json = doc(app, { excludeTags: ["internal"] });

    expect(json.paths["/api/pub"]).toBeDefined();
    expect(json.paths["/api/internal"]).toBeUndefined();
  });

  it("should match excludeTags against the group and against the tag as the document prints it", () => {
    class NestedTagApp {
      pub = $action({
        path: "/pub",
        method: "GET",
        group: "public:users",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
      admin = $action({
        path: "/admin",
        method: "GET",
        group: "admin:users",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const printed = doc(Alepha.create().with(NestedTagApp));
    expect(printed.paths["/api/admin"].get.tags).toEqual(["admin / users"]);

    for (const spelling of ["admin:users", "admin / users"]) {
      const json = doc(Alepha.create().with(NestedTagApp), {
        excludeTags: [spelling],
      });

      expect(json.paths["/api/pub"], spelling).toBeDefined();
      expect(json.paths["/api/admin"], spelling).toBeUndefined();
    }
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: rewrite
// -------------------------------------------------------------------------------------------------------------------------

describe("rewrite", () => {
  it("should allow rewriting the OpenAPI document", () => {
    class RewriteApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(RewriteApp);
    const json = doc(app, {
      rewrite: (d) => {
        d.info.title = "Rewritten Title";
        d.info.description = "Added by rewrite";
      },
    });

    expect(json.info.title).toBe("Rewritten Title");
    expect(json.info.description).toBe("Added by rewrite");
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: array body
// -------------------------------------------------------------------------------------------------------------------------

describe("array body", () => {
  it("should handle array request body", () => {
    class ArrayBodyApp {
      batch = $action({
        method: "POST",
        path: "/batch",
        schema: {
          body: z.array(z.object({ id: z.text() })),
          response: z.object({ count: z.number() }),
        },
        handler: async () => ({ count: 0 }),
      });
    }

    const app = Alepha.create().with(ArrayBodyApp);
    const json = doc(app);
    const body = json.paths["/api/batch"].post.requestBody;

    expect(body.content["application/json"]).toBeDefined();
    expect(body.content["application/json"].schema.type).toBe("array");
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: $ref schemas
// -------------------------------------------------------------------------------------------------------------------------

describe("$ref schemas", () => {
  it("should extract titled schemas into components/schemas", () => {
    class RefApp {
      getItem = $action({
        path: "/getItem",
        method: "GET",
        schema: {
          response: z.object({ id: z.text() }).meta({ title: "ItemResponse" }),
        },
        handler: async () => ({ id: "1" }),
      });
    }

    const app = Alepha.create().with(RefApp);
    const json = doc(app);

    const resp =
      json.paths["/api/getItem"].get.responses["200"].content[
        "application/json"
      ].schema;
    expect(resp).toEqual({ $ref: "#/components/schemas/ItemResponse" });
    expect(json.components?.schemas?.ItemResponse).toBeDefined();
    expect(json.components?.schemas?.ItemResponse.type).toBe("object");
  });

  it("should inline untitled schemas", () => {
    class InlineApp {
      getInline = $action({
        path: "/getInline",
        method: "GET",
        schema: {
          response: z.object({ id: z.text() }),
        },
        handler: async () => ({ id: "1" }),
      });
    }

    const app = Alepha.create().with(InlineApp);
    const json = doc(app);

    const resp =
      json.paths["/api/getInline"].get.responses["200"].content[
        "application/json"
      ].schema;
    expect(resp.type).toBe("object");
    expect(resp.$ref).toBeUndefined();
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: path params
// -------------------------------------------------------------------------------------------------------------------------

describe("path params", () => {
  it("should convert :param to {param}", () => {
    const swagger = alepha.inject(ServerSwaggerProvider);
    expect(swagger.replacePathParams("/users/:id")).toBe("/users/{id}");
    expect(swagger.replacePathParams("/users/:id/posts/:postId")).toBe(
      "/users/{id}/posts/{postId}",
    );
    expect(swagger.replacePathParams("/static")).toBe("/static");
  });

  it("should extract param description from schema", () => {
    class ParamDescApp {
      getItem = $action({
        method: "GET",
        path: "/items/:id",
        schema: {
          params: z.object({
            id: z.text({ description: "The item identifier" }),
          }),
          response: z.text(),
        },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(ParamDescApp);
    const json = doc(app);
    const param = json.paths["/api/items/{id}"].get.parameters[0];

    expect(param.description).toBe("The item identifier");
    expect(param.schema.description).toBeUndefined();
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: removePrivateFields
// -------------------------------------------------------------------------------------------------------------------------

describe("removePrivateFields", () => {
  it("should remove excluded keys from nested objects", () => {
    const swagger = alepha.inject(ServerSwaggerProvider);
    const obj = {
      a: 1,
      "~options": { x: 1 },
      nested: {
        b: 2,
        "~options": { y: 2 },
        deep: {
          c: 3,
          secret: "hidden",
        },
      },
    };

    swagger.removePrivateFields(obj, ["~options", "secret"]);

    expect(obj).toEqual({
      a: 1,
      nested: {
        b: 2,
        deep: {
          c: 3,
        },
      },
    });
  });

  it("should handle arrays", () => {
    const swagger = alepha.inject(ServerSwaggerProvider);
    const obj = {
      items: [
        { id: 1, "~options": true },
        { id: 2, "~options": false },
      ],
    };

    swagger.removePrivateFields(obj, ["~options"]);

    expect(obj).toEqual({
      items: [{ id: 1 }, { id: 2 }],
    });
  });

  it("should handle circular references without infinite loop", () => {
    const swagger = alepha.inject(ServerSwaggerProvider);
    const obj: any = { a: 1 };
    obj.self = obj;

    swagger.removePrivateFields(obj, ["a"]);

    expect(obj.a).toBeUndefined();
    expect(obj.self).toBe(obj);
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: multipart request bodies
// -------------------------------------------------------------------------------------------------------------------------

describe("multipart request bodies", () => {
  class UploadApp {
    buffered = $action({
      method: "POST",
      path: "/buffered",
      schema: {
        body: z.object({ file: z.file(), name: z.text() }),
        response: z.text(),
      },
      handler: async () => "ok",
    });

    // The framework's own upload endpoint takes its bytes in flight. Documented
    // as JSON, every client generated from this spec sends the wrong
    // content-type, and the endpoint that broke this way was `POST /api/files`.
    streamed = $action({
      method: "POST",
      path: "/streamed",
      schema: {
        body: z.object({ file: z.stream() }),
        response: z.text(),
      },
      handler: async () => "ok",
    });

    plain = $action({
      method: "POST",
      path: "/plain",
      schema: {
        body: z.object({ name: z.text() }),
        response: z.text(),
      },
      handler: async () => "ok",
    });
  }

  const uploads = () => doc(Alepha.create().with(UploadApp)) as any;

  it("documents a z.file() body as multipart/form-data", () => {
    const content = uploads().paths["/api/buffered"].post.requestBody.content;

    expect(Object.keys(content)).toEqual(["multipart/form-data"]);
  });

  it("documents a z.stream() body as multipart/form-data", () => {
    const content = uploads().paths["/api/streamed"].post.requestBody.content;

    expect(Object.keys(content)).toEqual(["multipart/form-data"]);
  });

  it("documents a body with no bytes as JSON", () => {
    const content = uploads().paths["/api/plain"].post.requestBody.content;

    expect(Object.keys(content)).toEqual(["application/json"]);
  });

  it("describes both kinds of byte field as a binary string", () => {
    // `format: "stream"` is Alepha's word for how the bytes reach the handler.
    // OpenAPI has no such format, and a reader (Swagger UI, a generator) that
    // does not recognise it renders no file picker at all.
    const streamed =
      uploads().paths["/api/streamed"].post.requestBody.content[
        "multipart/form-data"
      ].schema.properties.file;
    const buffered =
      uploads().paths["/api/buffered"].post.requestBody.content[
        "multipart/form-data"
      ].schema.properties.file;

    expect(buffered).toMatchObject({ type: "string", format: "binary" });
    expect(streamed).toMatchObject({ type: "string", format: "binary" });
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: disabled
// -------------------------------------------------------------------------------------------------------------------------

describe("disabled", () => {
  const start = async (disabled: boolean) => {
    class DocsApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
      docs = $swagger({ disabled });
    }

    const app = Alepha.create({ env: { SERVER_PORT: 0 } }).with(DocsApp);
    // The document is generated by the `configure` hook: a container that
    // never starts has none, disabled or not.
    await app.start();
    const response = await fetch(
      `${app.inject(ServerProvider).hostname}/docs/json`,
    );
    await response.text();
    const json = app.inject(ServerSwaggerProvider).json;
    await app.stop();
    return { json, status: response.status };
  };

  it("should generate and serve the spec when not disabled", async () => {
    const { json, status } = await start(false);

    expect(json?.paths["/api/hello"]).toBeDefined();
    expect(status).toBe(200);
  });

  it("should neither generate nor serve the spec when disabled", async () => {
    const { json, status } = await start(true);

    expect(json).toBeUndefined();
    expect(status).toBe(404);
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: default info
// -------------------------------------------------------------------------------------------------------------------------

describe("default info", () => {
  it("should use default info when not provided", () => {
    class DefaultApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(DefaultApp);
    const json = doc(app);

    expect(json.info).toEqual({
      title: "API Documentation",
      version: "1.0.0",
    });
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: tags
// -------------------------------------------------------------------------------------------------------------------------

describe("tags", () => {
  it("should format colon-separated groups as slash-separated tags", () => {
    class TagApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        group: "admin:users",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(TagApp);
    const json = doc(app);
    const op = json.paths["/api/hello"].get;

    expect(op.tags).toEqual(["admin / users"]);
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: summary and description
// -------------------------------------------------------------------------------------------------------------------------

describe("summary and description", () => {
  it("should include summary and description in operation", () => {
    class SummaryApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        summary: "Say hello",
        description: "Returns a greeting",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(SummaryApp);
    const json = doc(app);
    const op = json.paths["/api/hello"].get;

    expect(op.summary).toBe("Say hello");
    expect(op.description).toBe("Returns a greeting");
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: actions without schema are skipped
// -------------------------------------------------------------------------------------------------------------------------

describe("actions without schema", () => {
  it("should skip actions without schema", () => {
    class NoSchemaApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(NoSchemaApp);
    const json = doc(app);

    expect(Object.keys(json.paths)).toHaveLength(0);
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: deprecated
// -------------------------------------------------------------------------------------------------------------------------

describe("deprecated", () => {
  it("should mark action as deprecated when flag is set", () => {
    class DeprecatedApp {
      old = $action({
        path: "/old",
        method: "GET",
        deprecated: true,
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(DeprecatedApp);
    const json = doc(app);
    const op = json.paths["/api/old"].get;

    expect(op.deprecated).toBe(true);
  });

  it("should not include deprecated field when not set", () => {
    class NormalApp {
      current = $action({
        path: "/current",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(NormalApp);
    const json = doc(app);
    const op = json.paths["/api/current"].get;

    expect(op.deprecated).toBeUndefined();
  });

  it("should not include deprecated field when explicitly false", () => {
    class NotDeprecatedApp {
      active = $action({
        path: "/active",
        method: "GET",
        deprecated: false,
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(NotDeprecatedApp);
    const json = doc(app);
    const op = json.paths["/api/active"].get;

    expect(op.deprecated).toBeUndefined();
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: servers
// -------------------------------------------------------------------------------------------------------------------------

describe("servers", () => {
  it("should auto-populate servers from hostname", () => {
    class ServerApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(ServerApp);
    const json = doc(app);

    expect(json.servers).toBeDefined();
    expect(json.servers).toHaveLength(1);
    expect(json.servers![0].url).toBeDefined();
  });

  it("should use custom servers when provided", () => {
    class CustomServerApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(CustomServerApp);
    const json = doc(app, {
      servers: [
        { url: "https://api.example.com", description: "Production" },
        { url: "https://staging.example.com", description: "Staging" },
      ],
    });

    expect(json.servers).toEqual([
      { url: "https://api.example.com", description: "Production" },
      { url: "https://staging.example.com", description: "Staging" },
    ]);
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: response descriptions
// -------------------------------------------------------------------------------------------------------------------------

describe("response descriptions", () => {
  it("should use 'OK' for 200 responses", () => {
    class OkApp {
      hello = $action({
        path: "/hello",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(OkApp);
    const json = doc(app);

    expect(json.paths["/api/hello"].get.responses["200"].description).toBe(
      "OK",
    );
  });

  it("should use 'No Content' for 204 responses", () => {
    class NoContentApp {
      fire = $action({
        path: "/fire",
        method: "GET",
        schema: {},
        handler: async () => {},
      });
    }

    const app = Alepha.create().with(NoContentApp);
    const json = doc(app);

    expect(json.paths["/api/fire"].get.responses["204"].description).toBe(
      "No Content",
    );
  });
});

// -------------------------------------------------------------------------------------------------------------------------
// Tests: examples
// -------------------------------------------------------------------------------------------------------------------------

describe("examples", () => {
  it("should extract examples from query param schema", () => {
    class ExampleQueryApp {
      search = $action({
        path: "/search",
        method: "GET",
        schema: {
          query: z.object({
            q: z.text({ examples: ["hello world"] }),
          }),
          response: z.text(),
        },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(ExampleQueryApp);
    const json = doc(app);
    const param = json.paths["/api/search"].get.parameters[0];

    expect(param.example).toBe("hello world");
  });

  it("should extract default as example from query param schema", () => {
    class DefaultQueryApp {
      search = $action({
        path: "/search",
        method: "GET",
        schema: {
          query: z.object({
            page: z.number().default(1),
          }),
          response: z.text(),
        },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(DefaultQueryApp);
    const json = doc(app);
    const param = json.paths["/api/search"].get.parameters[0];

    expect(param.example).toBe(1);
  });

  it("should extract examples from path param schema", () => {
    class ExampleParamApp {
      getUser = $action({
        method: "GET",
        path: "/users/:id",
        schema: {
          params: z.object({
            id: z.text({ examples: ["usr_abc123"] }),
          }),
          response: z.text(),
        },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(ExampleParamApp);
    const json = doc(app);
    const param = json.paths["/api/users/{id}"].get.parameters[0];

    expect(param.example).toBe("usr_abc123");
  });

  it("should not add example when none exists", () => {
    class NoExampleApp {
      search = $action({
        path: "/search",
        method: "GET",
        schema: {
          query: z.object({
            q: z.text(),
          }),
          response: z.text(),
        },
        handler: async () => "ok",
      });
    }

    const app = Alepha.create().with(NoExampleApp);
    const json = doc(app);
    const param = json.paths["/api/search"].get.parameters[0];

    expect(param.example).toBeUndefined();
  });
});
