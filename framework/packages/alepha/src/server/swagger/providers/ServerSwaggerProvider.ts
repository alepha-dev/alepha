import {
  $hook,
  $inject,
  $store,
  Alepha,
  isTypeFile,
  isTypeStream,
  MIDDLEWARE_PERMISSIONS,
  MIDDLEWARE_PROTECTED,
  MIDDLEWARE_RESPONSES,
  MIDDLEWARE_ROLES,
  type MiddlewareMetadata,
  TimeoutError,
  type ZObject,
  type ZType,
  z,
} from "alepha";
import { Duration } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $action,
  type ActionPrimitive,
  errorSchema,
  type HttpErrorClass,
  InternalServerError,
  isMultipart,
  type RequestConfigSchema,
  ServerProvider,
  ServerRouterProvider,
  statusTextByStatus,
} from "alepha/server";

import { swaggerOptions } from "../atoms/swaggerOptionsAtom.ts";
import {
  $swagger,
  type OpenApiDocument,
  type OpenApiOperation,
  type SwaggerPrimitiveOptions,
} from "../primitives/$swagger.ts";

export class ServerSwaggerProvider {
  public static readonly id: string = "alepha.server.ServerSwaggerProvider";
  protected readonly serverRouterProvider = $inject(ServerRouterProvider);
  protected readonly serverProvider = $inject(ServerProvider);
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly options = $store(swaggerOptions);

  public json?: OpenApiDocument;

  protected readonly configure = $hook({
    on: "configure",
    priority: "last", // wait for all configurations, sometimes some actions are registered late!
    handler: async (alepha) => {
      const options = alepha.primitives($swagger)?.[0]?.options;
      if (!options) {
        return;
      }
      // OpenAPI needs every action's schema: the classes a build list let
      // the app declare without creating are created here, once (#Q3403).
      await alepha.loadDeclared();
      alepha.createDeclared();

      this.json = await this.setupSwaggerPlugin(options);
    },
  });

  public generateSwaggerDoc(options: SwaggerPrimitiveOptions): OpenApiDocument {
    const json = this.configureOpenApi(
      this.alepha.primitives($action),
      options,
    );

    const webhooks = this.webhookPathItems();
    if (webhooks) {
      json["x-webhooks"] = webhooks;
    }

    if (options.rewrite) {
      options.rewrite(json);
    }

    return json;
  }

  /**
   * The `x-webhooks` section: one path item per `$webhook` in the container,
   * or `undefined` when there is none.
   *
   * The document stays OpenAPI 3.0.0, where the top-level `webhooks` field
   * does not exist (it is 3.1), so the events go under the extension key
   * documentation tools read for 3.0 documents. Read by the primitive's
   * string name, so this module imports nothing from `alepha/api`; each
   * primitive builds its own entry, envelope included.
   */
  protected webhookPathItems(): Record<string, unknown> | undefined {
    const webhooks = this.alepha.primitives("$webhook") as unknown as Array<{
      name: string;
      openApiPathItem?: () => Record<string, unknown>;
    }>;
    const entries = webhooks.filter(
      (it) => typeof it.openApiPathItem === "function",
    );
    if (entries.length === 0) return undefined;
    return Object.fromEntries(
      entries.map((it) => [it.name, it.openApiPathItem!()]),
    );
  }

  protected async setupSwaggerPlugin(
    options: SwaggerPrimitiveOptions,
  ): Promise<OpenApiDocument | undefined> {
    if (options.disabled) {
      return;
    }

    const json = this.generateSwaggerDoc(options);

    const prefix = options.prefix ?? "/docs";

    this.configureSwaggerApi(prefix, json);

    this.log.info(`OpenAPI document available at ${prefix}/json`);

    return json;
  }

  protected configureOpenApi(
    actions: ActionPrimitive<RequestConfigSchema>[],
    doc: SwaggerPrimitiveOptions,
  ): OpenApiDocument {
    const openApi: OpenApiDocument = {
      openapi: "3.0.0",
      info: doc.info ?? {
        title: "API Documentation",
        version: "1.0.0",
      },
      servers: doc.servers ?? [{ url: this.serverProvider.hostname }],
      paths: {},
      components: {},
    };

    let hasSecurity = false;
    const excludeTags = doc.excludeTags ?? [];
    const schemas: Record<string, any> = {};

    const toJson = (source: ZType): any => {
      let json: any;
      try {
        json = z.toJSONSchema(source);
      } catch {
        json = {};
      }
      // zod stamps a `$schema` dialect URL we don't want in OpenAPI fragments.
      json.$schema = undefined;
      // Alepha's internal `~`-prefixed metadata is already gone: `z.toJSONSchema`
      // strips it for every consumer. Only the document's own `excludeKeys`
      // remain to apply here.
      this.removePrivateFields(json, this.options.excludeKeys || []);
      return json;
    };

    /**
     * A form body, with its byte fields spelled the way OpenAPI spells them.
     *
     * `z.file()` and `z.stream()` are tagged `format: "binary"` / `"stream"`:
     * Alepha's words for *how the bytes reach the handler*, which is a question
     * OpenAPI does not ask and has no vocabulary for. Emitted raw, a reader
     * that does not recognise the format renders no file picker at all.
     *
     * Not routed through {@link schema} on purpose: a titled body would be
     * hoisted into `components/schemas` and shared, and these fields are
     * rewritten per use.
     */
    const multipartSchema = (body: ZObject): any => {
      const json = toJson(body);
      const shape = z.schema.shape(body);
      for (const key in shape) {
        const field = z.schema.unwrap(shape[key]);
        if (!isTypeFile(field) && !isTypeStream(field)) {
          continue;
        }
        json.properties ??= {};
        json.properties[key] = {
          ...json.properties[key],
          type: "string",
          format: "binary",
        };
      }
      return json;
    };

    const schema = (source: ZType): any => {
      const json = toJson(source);
      // A titled schema is hoisted into `components/schemas` and referenced.
      const title =
        (typeof source?.meta === "function"
          ? source.meta()?.title
          : undefined) ?? json.title;
      if (typeof title === "string") {
        schemas[title] = json;
        return { $ref: `#/components/schemas/${title}` };
      }
      return json;
    };

    /**
     * A streamed response: bytes, as {@link multipartSchema} spells them.
     */
    const binarySchema = (source: ZType): any => ({
      ...toJson(source),
      type: "string",
      format: "binary",
    });

    for (const route of actions) {
      if (!route.options.schema) {
        continue;
      }

      const response = this.getResponseSchema(route);

      // Either spelling: the group as declared (`admin:users`) or the tag as
      // the document prints it (`admin / users`).
      const tag = route.group.replaceAll(":", " / ");
      if (excludeTags.includes(route.group) || excludeTags.includes(tag)) {
        continue;
      }

      if (route.options.hide) {
        continue;
      }

      const operation: OpenApiOperation = {
        operationId: route.name,
        summary: route.options.summary,
        description: route.options.description,
        deprecated: route.options.deprecated || undefined,
        tags: [tag],
        responses: {},
      };

      if (response.content.length > 0) {
        operation.responses["200"] = {
          description: this.getStatusDescription(200),
          content: Object.fromEntries(
            response.content.map((it) => [
              it.type,
              {
                schema: isTypeStream(it.schema)
                  ? binarySchema(it.schema)
                  : schema(it.schema),
              },
            ]),
          ),
        };
      }
      if (response.empty) {
        operation.responses["204"] = {
          description: this.getStatusDescription(204),
        };
      }

      // The capability flag, not the middleware's name: anything that turns
      // a visitor away for who they are is documented the same way.
      const isSecured = route.middlewares.some(
        (m) => m?.meta?.[MIDDLEWARE_PROTECTED] === "true",
      );

      if (isSecured) {
        operation.security = [{ bearerAuth: [] }];
        operation.responses["401"] = {
          description: "Unauthorized",
        };
        hasSecurity = true;
      }

      if (
        z.schema.isObject(route.options.schema.body) ||
        z.schema.isArray(route.options.schema.body)
      ) {
        // `isMultipart`, not a second predicate of this module's own. The one
        // that used to live here answered for `z.file()` alone, so a route
        // taking its bytes in flight was documented as JSON, and it had
        // already missed `.optional()` the same way. One reading of "is this
        // multipart" for the client, the server and the spec.
        if (
          z.schema.isObject(route.options.schema.body) &&
          isMultipart({ schema: route.options.schema })
        ) {
          operation.requestBody = {
            required: true,
            content: {
              "multipart/form-data": {
                schema: multipartSchema(route.options.schema.body),
              },
            },
          };
        } else {
          operation.requestBody = {
            required: true,
            content: {
              "application/json": {
                schema: schema(route.options.schema.body),
              },
            },
          };
        }
      }

      if (z.schema.isObject(route.options.schema.query)) {
        operation.parameters ??= [];
        const requiredKeys: string[] = z.schema.requiredInputKeys(
          route.options.schema.query,
        );
        for (const [key, value] of Object.entries(
          z.schema.shape(route.options.schema.query),
        )) {
          const param: any = {
            name: key,
            in: "query",
            required: requiredKeys.includes(key),
            schema: schema(value),
          };
          const example = this.extractExample(value);
          if (example !== undefined) param.example = example;
          operation.parameters.push(param);
        }
      }

      if (z.schema.isObject(route.options.schema.params)) {
        operation.parameters ??= [];
        for (const [key, value] of Object.entries(
          z.schema.shape(route.options.schema.params),
        )) {
          const valueMeta =
            typeof value?.meta === "function" ? (value.meta() ?? {}) : {};
          const description =
            typeof valueMeta.description === "string"
              ? valueMeta.description
              : undefined;
          const ref = schema(value);
          ref.description = undefined;
          const param: any = {
            name: key,
            in: "path",
            required: true,
            description,
            schema: ref,
          };
          const example = this.extractExample(value);
          if (example !== undefined) param.example = example;
          operation.parameters.push(param);
        }
      }

      const hasValidation =
        operation.requestBody || operation.parameters?.length;
      if (hasValidation) {
        operation.responses["400"] = {
          description: "Bad Request",
        };
      }

      if (route.errors !== undefined) {
        this.documentErrors(operation, route, schema);
      }

      if (route.timeout !== undefined) {
        this.documentTimeout(operation, schema);
      }

      this.documentAlephaMetadata(operation, route);

      const url = route.prefix + this.replacePathParams(route.path);

      openApi.paths[url] = {
        ...openApi.paths[url],
        [route.method.toLowerCase()]: operation,
      };
    }

    if (hasSecurity && openApi.components) {
      openApi.components.securitySchemes = {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description:
            "Enter a JWT token or API key. Both are accepted as Bearer tokens.",
        },
      };
    }

    if (openApi.components) openApi.components.schemas = schemas;

    return JSON.parse(JSON.stringify(openApi));
  }

  /**
   * Document the responses of a strict action (one declaring `errors`):
   * what its middlewares answer instead of running it (their
   * `MIDDLEWARE_RESPONSES` meta), each declared error with its code and
   * `data` schema, and the 500 an undeclared error becomes.
   *
   * Two declared errors sharing a status are a `oneOf` on that status.
   * Actions without `errors` never reach this, so their output is unchanged.
   */
  protected documentErrors(
    operation: OpenApiOperation,
    route: ActionPrimitive<RequestConfigSchema>,
    schema: (source: ZType) => any,
  ): void {
    for (const status of this.getMiddlewareResponses(route.middlewares)) {
      operation.responses[String(status)] ??= {
        description: this.getStatusDescription(status),
      };
    }

    const byStatus = new Map<string, any[]>();
    for (const cls of [...(route.errors ?? []), InternalServerError]) {
      const { code, status } = this.getErrorIdentity(cls);
      const key = status === undefined ? "default" : String(status);
      const refs = byStatus.get(key) ?? [];
      refs.push(schema(this.getErrorSchema(cls, code)));
      byStatus.set(key, refs);
    }

    for (const [key, refs] of byStatus) {
      const unique = [...new Map(refs.map((r) => [JSON.stringify(r), r]))];
      const values = unique.map(([, r]) => r);
      operation.responses[key] = {
        description:
          key === "default" ? "Error" : this.getStatusDescription(Number(key)),
        content: {
          "application/json": {
            schema: values.length === 1 ? values[0] : { oneOf: values },
          },
        },
      };
    }
  }

  /**
   * Stamp what Alepha knows about an operation under `x-alepha-*` keys, which
   * standard OpenAPI viewers ignore and `$uiSwagger` reads:
   *
   * - `x-alepha-action`: `{ name, group }`, the `$action` as `useClient` names it.
   * - `x-alepha-middlewares`: the names of the middlewares it runs through, in order.
   * - `x-alepha-security`: `{ roles?, permissions? }` when a middleware gates it
   *   (`MIDDLEWARE_PROTECTED`): any one role admits, every permission is required.
   *   Read from the `MIDDLEWARE_ROLES` / `MIDDLEWARE_PERMISSIONS` meta, never
   *   from a middleware's name.
   * - `x-alepha-errors`: the names of the declared errors, for a strict action.
   * - `x-alepha-timeout`: the deadline in milliseconds, own or global.
   *
   * A key with nothing to say is left out.
   */
  protected documentAlephaMetadata(
    operation: OpenApiOperation,
    route: ActionPrimitive<RequestConfigSchema>,
  ): void {
    operation["x-alepha-action"] = { name: route.name, group: route.group };

    const middlewares = route.middlewares.filter(
      (m): m is MiddlewareMetadata => !!m,
    );
    if (middlewares.length) {
      operation["x-alepha-middlewares"] = middlewares.map((m) => m.name);
    }

    const gates = middlewares.filter(
      (m) => m.meta?.[MIDDLEWARE_PROTECTED] === "true",
    );
    if (gates.length) {
      const list = (key: string): string[] => [
        ...new Set(
          gates.flatMap((m) =>
            (m.meta?.[key] ?? "")
              .split(",")
              .map((it) => it.trim())
              .filter(Boolean),
          ),
        ),
      ];
      const roles = list(MIDDLEWARE_ROLES);
      const permissions = list(MIDDLEWARE_PERMISSIONS);
      operation["x-alepha-security"] = {
        ...(roles.length ? { roles } : {}),
        ...(permissions.length ? { permissions } : {}),
      };
    }

    if (route.errors !== undefined) {
      operation["x-alepha-errors"] = route.errors.map(
        (cls) => this.getErrorIdentity(cls as HttpErrorClass).code,
      );
    }

    const timeout = route.timeout;
    if (timeout !== undefined) {
      operation["x-alepha-timeout"] = new Duration(timeout).asMilliseconds();
    }
  }

  /**
   * Document the 503 `TimeoutError` of an action with an effective timeout
   * (its own, or the `serverApiOptions` default). Joins a 503 the action's
   * declared errors already document as a `oneOf`.
   */
  protected documentTimeout(
    operation: OpenApiOperation,
    schema: (source: ZType) => any,
  ): void {
    const cls = TimeoutError as unknown as HttpErrorClass;
    const ref = schema(this.getErrorSchema(cls, TimeoutError.name));
    const existing =
      operation.responses["503"]?.content?.["application/json"]?.schema;
    const all = existing ? [...(existing.oneOf ?? [existing]), ref] : [ref];
    const values = [
      ...new Map(all.map((r: any) => [JSON.stringify(r), r])).values(),
    ];
    operation.responses["503"] = {
      description: this.getStatusDescription(503),
      content: {
        "application/json": {
          schema: values.length === 1 ? values[0] : { oneOf: values },
        },
      },
    };
  }

  /**
   * The statuses the middlewares declare in their `MIDDLEWARE_RESPONSES`
   * meta, deduplicated and sorted.
   */
  protected getMiddlewareResponses(
    middlewares: Array<MiddlewareMetadata | undefined>,
  ): number[] {
    const statuses = new Set<number>();
    for (const middleware of middlewares) {
      const value = middleware?.meta?.[MIDDLEWARE_RESPONSES];
      for (const part of value?.split(",") ?? []) {
        const status = Number(part.trim());
        if (Number.isInteger(status)) statuses.add(status);
      }
    }
    return [...statuses].sort((a, b) => a - b);
  }

  /**
   * The name and status of a declared error class: its `name`, and the
   * `status` its defaults give (none for an error that takes it at runtime).
   */
  protected getErrorIdentity(cls: HttpErrorClass): {
    code: string;
    status?: number;
  } {
    const statics = cls as unknown as { defaults?: { status?: number } };
    return { code: cls.name, status: statics.defaults?.status };
  }

  /**
   * The JSON body of one declared error, `{ name, message, data, cause? }`:
   * `name` fixed, `data` typed by the class's merged schema, titled by the
   * name so it is hoisted into `components/schemas`.
   */
  protected getErrorSchema(cls: HttpErrorClass, code: string): ZType {
    const data = (cls as unknown as { schema?: ZObject }).schema;
    return errorSchema
      .extend({
        name: z.literal(code),
        ...(data ? { data } : {}),
      })
      .meta({ title: code })
      .describe(`The ${code} error`);
  }

  public replacePathParams(url: string): string {
    return url.replace(/:\w+/g, (match) => {
      const paramName = match.slice(1);
      return `{${paramName}}`;
    });
  }

  /**
   * What a successful call answers, as the router serves it: the bodies it may
   * send, one per content type, and whether it may send none (a 204).
   *
   * Never nothing: an action whose response cannot be described still has its
   * operation, with a generic body.
   */
  public getResponseSchema(route: ActionPrimitive<RequestConfigSchema>): {
    content: Array<{ type: string; schema: ZType }>;
    empty: boolean;
  } {
    const source: ZType | undefined = route.options.schema?.response;
    if (!source) {
      return { content: [], empty: true };
    }

    const bodies = this.getResponseBodies(source);
    const byType = new Map<string, ZType[]>();
    for (const { type, schema } of bodies) {
      if (type && schema) {
        byType.set(type, [...(byType.get(type) ?? []), schema]);
      }
    }

    const whole = byType.size === 1 && bodies.every((it) => it.type);
    return {
      content: [...byType].map(([type, schemas]) => ({
        type,
        // A union served under one content type stays the schema it was
        // declared as, title included.
        schema: whole
          ? source
          : schemas.length === 1
            ? schemas[0]
            : (z.union(schemas as [ZType, ZType]) as ZType),
      })),
      empty: bodies.some((it) => !it.type),
    };
  }

  /**
   * The bodies a response schema allows, each with its content type; one
   * without a type is no body at all. A union has those of its members.
   */
  protected getResponseBodies(
    source: ZType,
  ): Array<{ type?: string; schema?: ZType }> {
    const schema = z.schema.unwrap(source);

    // Before the wrappers: the router serves an optional file as a file, and
    // refuses to serve none.
    if (isTypeFile(schema)) {
      return [{ type: "application/octet-stream", schema }];
    }

    if (this.isAbsentable(source)) {
      // The router answers `undefined` and `null` alike: a 204. What was
      // said of the wrapper (its title, its description) is said of the body.
      const meta = z.schema.meta(source);
      return [
        ...this.getResponseBodies(
          Object.keys(meta).length > 0 ? schema.meta(meta) : schema,
        ),
        {},
      ];
    }

    if (z.schema.isUnion(schema)) {
      return z.schema
        .options(schema)
        .flatMap((option) => this.getResponseBodies(option));
    }

    if (
      z.schema.isVoid(schema) ||
      z.schema.isNull(schema) ||
      z.schema.isUndefined(schema) ||
      (z.schema.isLiteral(schema) && schema.value === null)
    ) {
      return [{}];
    }

    if (isTypeStream(schema)) {
      return [{ type: "application/octet-stream", schema: source }];
    }

    // The router serves a scalar as text, not JSON.
    if (z.schema.isScalar(schema)) {
      return [{ type: "text/plain", schema: source }];
    }

    return [{ type: "application/json", schema: source }];
  }

  /**
   * Whether a schema is optional or nullable, under any of its wrappers.
   */
  protected isAbsentable(source: ZType): boolean {
    let current: any = source;
    while (current) {
      if (z.schema.isOptional(current) || z.schema.isNullable(current)) {
        return true;
      }
      if (!z.schema.isDefault(current)) {
        return false;
      }
      current = current.unwrap();
    }
    return false;
  }

  protected extractExample(schema: any): any {
    const meta =
      typeof schema?.meta === "function" ? (schema.meta() ?? {}) : {};
    if (Array.isArray(meta.examples) && meta.examples.length > 0) {
      return meta.examples[0];
    }
    if (meta.example !== undefined) {
      return meta.example;
    }
    const def = z.schema.defaultValue(schema);
    if (def !== undefined) {
      return def;
    }
    return undefined;
  }

  protected getStatusDescription(status: number): string {
    switch (status) {
      case 200:
        return "OK";
      case 201:
        return "Created";
      case 204:
        return "No Content";
      case 400:
        return "Bad Request";
      case 401:
        return "Unauthorized";
      case 403:
        return "Forbidden";
      case 404:
        return "Not Found";
      case 500:
        return "Internal Server Error";
      default:
        return statusTextByStatus[status] ?? "";
    }
  }

  protected configureSwaggerApi(prefix: string, json: OpenApiDocument): void {
    this.serverRouterProvider.createRoute({
      method: "GET",
      path: `${prefix}/json`,
      schema: {
        response: z.json(),
      },
      handler: () => json,
    });
  }

  public removePrivateFields<T extends Record<string, any>>(
    obj: T,
    excludeList: string[],
  ): T {
    if (obj === null || typeof obj !== "object") return obj;

    const visited = new WeakSet();

    const traverse = (o: any): void => {
      if (visited.has(o)) return;
      visited.add(o);

      if (Array.isArray(o)) {
        for (let i = 0; i < o.length; i++) {
          const item = o[i];
          if (item !== null && typeof item === "object") {
            traverse(item);
          }
        }
      } else {
        for (const excludeKey of excludeList) {
          if (excludeKey in o) {
            delete o[excludeKey];
          }
        }
        for (const key in o) {
          const item = o[key];
          if (item !== null && typeof item === "object") {
            traverse(item);
          }
        }
      }
    };

    traverse(obj);
    return obj;
  }
}
