import type { PrimitiveSide, RuntimeRuleOverrides } from "alepha";
import {
  $atom,
  $inject,
  $store,
  AlephaError,
  type Async,
  createPrimitive,
  type Infer,
  type Middleware,
  type MiddlewareProvides,
  PipelineHandler,
  PipelinePrimitive,
  type PipelinePrimitiveOptions,
  SchemaValidationError,
  type ZObject,
  type ZType,
  z,
} from "alepha";
import { DateTimeProvider, type DurationLike } from "alepha/datetime";
import { KIND, OPTIONS } from "alepha/internal";
import { $logger } from "alepha/logger";

import { McpToolOutputError } from "../errors/McpError.ts";
import { McpToolView } from "../helpers/McpToolView.ts";
import { securePermissionNames } from "../helpers/securePermissionNames.ts";
import type {
  McpContext,
  McpIcon,
  McpUiResourceMeta,
  McpUiToolVisibility,
  McpJsonSchema,
  McpToolAnnotations,
  McpToolDescriptor,
  ToolHandlerArgs,
  ToolHandlerResult,
  ToolPrimitiveSchema,
} from "../interfaces/McpTypes.ts";
import { McpServerProvider } from "../providers/McpServerProvider.ts";
import type { ResourcePrimitive } from "./$resource.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Creates an MCP tool primitive for defining callable functions.
 *
 * Tools are the primary way for LLMs to interact with external systems through MCP.
 * Each tool has a name, description, typed parameters, and a handler function.
 *
 * **Key Features**
 * - Full TypeScript inference for parameters and results
 * - Automatic schema validation using Zod
 * - JSON Schema generation for MCP protocol
 * - Integration with MCP server provider
 *
 * **`$tool` or `$action({ mcp: true })`?** A feature that already is an
 * `$action` becomes an MCP tool with its `mcp` option, its input then being
 * `{ params, query, body }`. Keep a `$tool` for a tool with no HTTP surface,
 * a flat input an agent writes naturally, raw MCP content, or a handler that
 * reads `context` (elicitation, progress).
 *
 * A `$tool` can also be offered to the in-app assistant as it is:
 * `$ai({ tools: [this.tools.add] })` (`alepha/ai`). The model sees its
 * description and `schema.params`, the call runs as the turn's user, and it
 * waits for the user's confirmation unless `annotations.readOnlyHint` is
 * true.
 *
 * @example
 * ```ts
 * class CalculatorTools {
 *   add = $tool({
 *     description: "Add two numbers together",
 *     schema: {
 *       params: z.object({
 *         a: z.number(),
 *         b: z.number(),
 *       }),
 *       result: z.number(),
 *     },
 *     handler: async ({ params }) => {
 *       return params.a + params.b;
 *     },
 *   });
 *
 *   greet = $tool({
 *     description: "Generate a greeting message",
 *     schema: {
 *       params: z.object({
 *         name: z.text(),
 *       }),
 *       result: z.text(),
 *     },
 *     handler: async ({ params }) => {
 *       return `Hello, ${params.name}!`;
 *     },
 *   });
 * }
 * ```
 */
export const $tool = <
  T extends ToolPrimitiveSchema,
  const TUse extends readonly Middleware[] = [],
>(
  options: ToolPrimitiveOptions<T, TUse>,
): ToolPrimitive<T> => {
  return createPrimitive(
    ToolPrimitive<T>,
    options as unknown as ToolPrimitiveOptions<T>,
  );
};

// ---------------------------------------------------------------------------------------------------------------------

export interface ToolPrimitiveOptions<
  T extends ToolPrimitiveSchema,
  TUse extends readonly Middleware[] = readonly Middleware[],
> extends PipelinePrimitiveOptions<
  (
    args: ToolHandlerArgs<T, unknown> & MiddlewareProvides<TUse>,
  ) => Async<ToolHandlerResult<T>>
> {
  /**
   * The name of the tool.
   *
   * If not provided, defaults to the property key where the tool is declared.
   * Names should be descriptive and use kebab-case or snake_case.
   *
   * @example "calculate-sum"
   * @example "get_weather"
   */
  name?: string;

  /**
   * Human-friendly display title (spec 2025-11-25). Distinct from `name`,
   * which remains the programmatic identifier. Clients use `title` in
   * tool palettes / picker UIs.
   *
   * @example "Search Lore"
   */
  title?: string;

  /**
   * A human-readable description of what the tool does.
   *
   * This description is sent to the LLM to help it understand
   * when and how to use the tool. Be clear and specific.
   *
   * @example "Calculate the sum of two numbers"
   * @example "Retrieve current weather data for a given location"
   */
  description: string;

  /**
   * Behavior hints (spec 2025-03-26+). Clients use these to gate UI prompts
   * (e.g. require confirmation before a tool with `destructiveHint: true`).
   * None are guarantees — they are heuristics for the client, not the model.
   */
  annotations?: McpToolAnnotations;

  /**
   * Icons surfaced in client tool palettes / picker UIs (spec 2025-11-25).
   */
  icons?: McpIcon[];

  /**
   * Arbitrary metadata passed through to clients on the descriptor
   * (spec 2025-06-18+). For anything the protocol has no field for.
   */
  _meta?: Record<string, unknown>;

  /**
   * The MCP Apps view this tool's result is shown in: a host that supports
   * the extension renders the `ui://` resource in an iframe, hands it the
   * call's input and result, and lets it call tools back. Written to
   * `_meta.ui` on the descriptor, over any `ui` given in {@link _meta}.
   *
   * Every client sees it; one that does not know the extension ignores it,
   * so the tool's text result must stand on its own.
   *
   * @example { resource: "ui://charts/sales" }
   * @example { resource: this.chart, visibility: ["app"] }
   */
  ui?: ToolUiOptions;

  /**
   * Answer the call as a task (the `io.modelcontextprotocol/tasks`
   * extension): to a modern client that declares the extension and has a
   * client key, `tools/call` answers at once with the task's id, the tool
   * runs in the worker of the bound `McpTaskStore`, and the client polls
   * `tasks/get` for its result. Every other client gets the plain result,
   * waited for as without this option.
   *
   * `ttlMs` is how long the task and its result are kept, the server's
   * `taskTtlMs` by default.
   */
  task?: boolean | { ttlMs?: number };

  /**
   * Zod schema defining the tool's parameters and result type.
   *
   * - **params**: ZObject schema for input parameters (optional)
   * - **result**: ZType for the return value (optional)
   *
   * Schemas provide:
   * - Type inference for handler function
   * - Runtime validation of inputs
   * - JSON Schema generation for MCP protocol
   */
  schema?: T;

  /**
   * Middlewares run on every call, outermost first, before the handler.
   *
   * `use: [$secure({ roles })]` is how a tool requires a user, a role or a
   * permission; the handler then receives a non-optional `user`. The MCP
   * transport's `requireAuth` is the endpoint gate in front of every tool,
   * which an MCP client's OAuth discovery needs; per-tool rules are this.
   */
  use?: TUse;

  /**
   * How long a call may run, middlewares and handler, before it fails.
   *
   * A timed-out call returns a Tool Execution Error (`isError: true`, "Timed
   * out after 30 s"), not a JSON-RPC error, so the model can retry or narrow
   * its request. The call's signal aborts with a `TimeoutError`, so the
   * handler's outbound calls and queries stop too.
   *
   * None by default: the `mcpToolOptions` atom's `timeout` sets one for
   * every tool, and `false` opts this one out of it.
   */
  timeout?: DurationLike | false;

  /**
   * This tool's exceptions to the runtime rules, by rule: a wider limit, or
   * the rule turned off, each with the reason it is needed. Applied to the
   * active HTTP request unit while the tool runs.
   *
   * @example
   * ```ts
   * rules: {
   *   "response.too-large": { limit: 16 * 1024 * 1024, reason: "returns inline base64 attachments" },
   * }
   * ```
   */
  rules?: RuntimeRuleOverrides;

  /**
   * The handler function that executes when the tool is called.
   *
   * Receives validated parameters and returns the result.
   * Errors thrown here are caught and returned as MCP errors.
   *
   * @param args - Object containing validated params
   * @returns The tool result (can be async)
   */
  handler: (
    args: ToolHandlerArgs<T> & MiddlewareProvides<TUse>,
  ) => Async<ToolHandlerResult<T>>;
}

/**
 * The `ui` option of a `$tool`: its MCP Apps view, either a React component
 * of the app (`view`) or a `ui://` resource declared apart (`resource`). One
 * of the two, never both.
 */
export interface ToolUiOptions {
  /**
   * The view's `ui://` resource, declared apart: its URI, or the `$resource`
   * itself.
   */
  resource?: string | ResourcePrimitive;

  /**
   * The view as a React component of the app, its default export:
   * `() => import("./SalesChart.tsx")`. `alepha build` builds it into one
   * self-contained HTML file embedded in the server bundle, and the tool
   * serves it as `ui://tools/<tool name>`. React and the component stay out
   * of the server bundle. `alepha dev` serves it from the Vite dev server.
   *
   * The component reads the call through `useMcpApp()` from
   * `alepha/mcp/view`.
   */
  view?: () => Promise<unknown>;

  /**
   * What the view tells the host (`csp`, `domain`, `prefersBorder`), for a
   * `view` only: a `resource` carries its own.
   */
  meta?: McpUiResourceMeta;

  /**
   * Who may call the tool: `["model", "app"]` when omitted (the spec's
   * default). `["app"]` hides it from the agent and leaves it to the view,
   * still a normal `tools/call`, authorized like any other.
   */
  visibility?: McpUiToolVisibility[];
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Options shared by every `$tool`.
 */
export const mcpToolOptions = $atom({
  name: "alepha.mcp.tool.options",
  schema: z.object({
    timeout: z
      .integer()
      .describe(
        "Milliseconds every $tool call may run before it returns a timed-out Tool Execution Error. Unset or 0: no timeout. A tool's own `timeout` wins.",
      )
      .optional(),
  }),
  default: {},
});

export type McpToolOptions = Infer<typeof mcpToolOptions.schema>;

declare module "alepha" {
  interface State {
    [mcpToolOptions.key]: McpToolOptions;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export class ToolPrimitive<
  T extends ToolPrimitiveSchema,
> extends PipelinePrimitive<ToolPrimitiveOptions<T>> {
  /**
   * `table` for the pure controller rule: served on request: the MCP server lists and calls it.
   */
  public static override readonly side: PrimitiveSide = "table";

  protected readonly mcpServer = $inject(McpServerProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly settings = $store(mcpToolOptions);
  protected readonly log = $logger();

  /**
   * Returns the name of the tool.
   */
  public get name(): string {
    return this.options.name ?? this.config.propertyKey;
  }

  /**
   * Returns the description of the tool.
   */
  public get description(): string {
    return this.options.description;
  }

  /**
   * Whether the tool declared a result schema. When true, `tools/call`
   * responses include `structuredContent` populated with the validated
   * result (spec 2025-06-18).
   */
  public hasOutputSchema(): boolean {
    return !!this.options.schema?.result;
  }

  protected outputSchemaCache?: { schema: McpJsonSchema; wrapped: boolean };

  protected inputSchemaCache?: McpJsonSchema;

  protected onInit(): void {
    this.mcpServer.registerTool(this);
    const ui = this.options.ui;
    if (!ui) {
      return;
    }
    if (ui.view && ui.resource) {
      throw new AlephaError(
        `MCP tool '${this.name}' declares both ui.view and ui.resource: a view is one or the other`,
      );
    }
    if (!ui.view && !ui.resource) {
      throw new AlephaError(
        `MCP tool '${this.name}' declares ui without a view or a resource`,
      );
    }
    if (ui.view) {
      this.mcpServer.registerView(
        new McpToolView({
          alepha: this.alepha,
          tool: this.name,
          view: ui.view,
          meta: ui.meta,
          source: (ui as Record<symbol, unknown>)[McpToolView.SOURCE] as
            | string
            | undefined,
        }),
      );
    }
  }

  /**
   * Whether this tool may be answered as a task.
   */
  public get isTask(): boolean {
    return !!this.options.task;
  }

  /**
   * The task ttl this tool asks for, when it names one.
   */
  public get taskTtlMs(): number | undefined {
    const task = this.options.task;
    return typeof task === "object" ? task.ttlMs : undefined;
  }

  /**
   * Validate `params` and run the tool's `$secure` gates, without the
   * handler or any other middleware: what a call answered as a task checks
   * before the task is created. A malformed argument throws the
   * `SchemaValidationError` `execute` would; a refusal, the gate's error.
   */
  public async checkCall(params: unknown, context?: McpContext): Promise<void> {
    if (this.options.schema?.params) {
      this.alepha.codec.decode(this.options.schema.params, params ?? {});
    }
    const gates = (this.options.use ?? []).filter(
      (it) => (it as any)[OPTIONS]?.name === "$secure",
    );
    if (gates.length === 0) {
      return;
    }
    await new PipelineHandler(() => undefined, gates).run(params, context);
  }

  /**
   * Whether this tool's view is a React component `alepha build` builds.
   */
  public get hasView(): boolean {
    return !!this.options.ui?.view;
  }

  /**
   * The handler behind the tool's `use` middlewares.
   */
  public override readonly handler = new PipelineHandler(
    this.innermost(),
    this.options.use,
    (run, args) => this.withDeadline(run, args),
  );

  protected override innermost(): (...args: any[]) => any {
    return (params: unknown, context?: McpContext) =>
      this.options.handler({
        params,
        context,
        user: this.currentUser(),
      } as never);
  }

  /**
   * The permissions this tool's `$secure` middlewares require, by name (`group:name` for an object permission).
   * Read from the pipeline's middleware metadata, so the server can evaluate
   * them before dispatch (a step-up challenge must be answered before a
   * progress stream commits the 200).
   */
  public get requiredPermissions(): string[] {
    return securePermissionNames(this.handler.metadata);
  }

  /**
   * The timeout a call runs under: the tool's own, else the
   * `mcpToolOptions` default. `undefined` when there is none.
   */
  public get timeout(): DurationLike | undefined {
    const own = this.options.timeout;
    if (own === false) {
      return undefined;
    }
    return own ?? (this.settings.timeout || undefined);
  }

  /**
   * Run the composed pipeline under the tool's deadline, when it has one, with
   * the deadline's signal as `context.signal`.
   */
  protected withDeadline(run: (...args: any[]) => any, args: any[]): any {
    const timeout = this.timeout;
    if (timeout === undefined) {
      return run(...args);
    }
    const [params, context] = args as [unknown, McpContext | undefined];
    return this.dateTime.deadline(
      (signal) => run(params, context && { ...context, signal }),
      timeout,
    );
  }

  /**
   * The user a `$secure` in `use` resolved: it publishes it in the
   * `alepha.security.user` slot for as long as the tool runs, which is the
   * user of THIS tool's gate. The HTTP request's user is the fallback only:
   * it may belong to a request the tool is merely called from, and carry
   * another gate's answer.
   */
  protected currentUser(): unknown {
    return (
      this.alepha.store.get("alepha.security.user") ??
      this.alepha.store.get("alepha.http.request")?.user
    );
  }

  /**
   * Execute the tool with the given parameters.
   *
   * @param params - Raw parameters to validate and pass to the handler
   * @param context - Optional context from the transport layer
   * @returns The tool result
   */
  public async execute(
    params: unknown,
    context?: McpContext,
  ): Promise<ToolHandlerResult<T>> {
    let validatedParams: any = params ?? {};

    // Input validation. A failure here IS the caller's fault, so the raw
    // SchemaValidationError propagates and the server reports it as a
    // self-correctable tool execution error (SEP-1303).
    if (this.options.schema?.params) {
      validatedParams = this.alepha.codec.decode(
        this.options.schema.params,
        validatedParams,
      );
    }

    const result = (await this.handler.run(
      validatedParams,
      context,
    )) as ToolHandlerResult<T>;

    // Output validation. A failure here is a bug in THIS tool, and must not
    // reach the caller wearing the same error type as an input failure — see
    // McpToolOutputError.
    if (this.options.schema?.result && result !== undefined) {
      try {
        return this.alepha.codec.encode(
          this.options.schema.result,
          result,
        ) as ToolHandlerResult<T>;
      } catch (error) {
        if (error instanceof SchemaValidationError) {
          throw new McpToolOutputError({
            tool: this.name,
            detail: `at ${error.data.path || "/"}: ${error.data.message || error.message}`,
          });
        }
        throw error;
      }
    }

    return result as ToolHandlerResult<T>;
  }

  /**
   * The `_meta.ui` the descriptor carries: a hand-written `_meta.ui` under
   * the typed {@link ToolPrimitiveOptions.ui}, whose keys win. `undefined`
   * without a typed `ui`.
   */
  protected uiMeta(): Record<string, unknown> | undefined {
    const typed = this.options.ui;
    if (!typed) {
      return undefined;
    }
    const written = this.options._meta?.ui;
    const ui: Record<string, unknown> =
      written && typeof written === "object" && !Array.isArray(written)
        ? { ...(written as Record<string, unknown>) }
        : {};
    ui.resourceUri = typed.view
      ? McpToolView.uriOf(this.name)
      : typeof typed.resource === "string"
        ? typed.resource
        : typed.resource?.uri;
    if (typed.visibility) {
      ui.visibility = [...typed.visibility];
    }
    return ui;
  }

  /**
   * Convert the tool to an MCP tool descriptor for protocol messages.
   *
   * Emits the spec 2025-11-25 surface: `title`, `annotations`, `icons`,
   * and (when `schema.result` is defined) `outputSchema` so the server
   * can populate `structuredContent` on call results.
   */
  public toDescriptor(): McpToolDescriptor {
    const inputSchema = this.inputSchema();

    const descriptor: McpToolDescriptor = {
      name: this.name,
      description: this.description,
      inputSchema,
    };

    if (this.options.title) descriptor.title = this.options.title;
    if (this.options.annotations)
      descriptor.annotations = this.options.annotations;
    if (this.options.icons && this.options.icons.length > 0) {
      descriptor.icons = this.options.icons;
    }
    if (this.options._meta) descriptor._meta = this.options._meta;
    const ui = this.uiMeta();
    if (ui) {
      descriptor._meta = { ...this.options._meta, ui };
    }

    // Output schema is emitted when the tool declares `schema.result`,
    // unlocking structured content on tools/call responses.
    const output = this.outputSchema();
    if (output) {
      descriptor.outputSchema = output.schema;
    }

    return descriptor;
  }

  /**
   * What this tool puts in `structuredContent`, or `undefined` when it
   * declares no result schema and there is nothing to put there.
   *
   * MCP requires `structuredContent` to be an object. A tool whose result is
   * a number, a string or a union - the quick start in the MCP guide returns
   * `z.number()` - has to travel under a key, and the advertised schema has
   * to say so, or a client validates the envelope against the bare value and
   * rejects it.
   */
  public toStructuredContent(
    result: unknown,
  ): Record<string, unknown> | undefined {
    const output = this.outputSchema();
    if (!output || result === undefined) {
      return undefined;
    }
    return output.wrapped ? { result } : (result as Record<string, unknown>);
  }

  /**
   * The advertised input schema: what the descriptor tells a client to send.
   *
   * Memoized for the same reason as `outputSchema`, and it is the heavier of
   * the two in practice. `tools/list` maps `toDescriptor` over every
   * registered tool, so an uncached conversion is paid once per tool per
   * request and grows with the size of the tool set. On Lore's server that
   * made `tools/list` the most CPU-expensive method the server has despite
   * touching no database at all.
   */
  protected inputSchema(): McpJsonSchema {
    if (!this.inputSchemaCache) {
      this.inputSchemaCache = this.options.schema?.params
        ? this.schemaToJsonSchema(this.options.schema.params)
        : { type: "object", properties: {}, required: [] };
    }
    return this.inputSchemaCache;
  }

  /**
   * The advertised output schema, and whether the declared result had to be
   * wrapped to get there.
   *
   * Memoized: `toDescriptor` and every `tools/call` ask for it, and
   * `z.toJSONSchema` walks the whole schema.
   *
   * The test is the JSON Schema's own `type`, not the zod node: a union of
   * objects carries no `type` at its root, so it is wrapped even though its
   * values happen to be objects. Predictable beats clever - what matters is
   * that the descriptor and the payload agree, which is what was broken.
   */
  protected outputSchema():
    | { schema: McpJsonSchema; wrapped: boolean }
    | undefined {
    if (!this.options.schema?.result) {
      return undefined;
    }
    if (!this.outputSchemaCache) {
      const out = this.propertyToJsonSchema(this.options.schema.result);
      this.outputSchemaCache =
        out.type === "object"
          ? { schema: out as unknown as McpJsonSchema, wrapped: false }
          : {
              schema: {
                type: "object",
                properties: { result: out },
                required: ["result"],
              },
              wrapped: true,
            };
    }
    return this.outputSchemaCache;
  }

  /**
   * Convert a Zod schema to JSON Schema format.
   *
   * Emits the 2020-12 dialect annotation at the root (spec 2025-11-25 /
   * SEP-1613 — JSON Schema 2020-12 is the default dialect for MCP).
   * The JSON Schema shapes Alepha emits today are already 2020-12-compatible;
   * this is just the dialect declaration.
   */
  protected schemaToJsonSchema(schema: ZObject): McpJsonSchema {
    let json: any;
    try {
      // Input mode: the descriptor tells the client what to SEND. A field
      // with `.default()` is optional on the way in, and a `.transform()`
      // is described by its input type; the output mode (zod's default)
      // marked the first as required and the second by what the handler
      // receives, so clients rejected calls the server would have accepted.
      json = z.toJSONSchema(schema, { io: "input" });
    } catch (error) {
      this.log.warn(
        `Tool '${this.name}': params schema cannot be expressed as JSON Schema, advertising an open object`,
        error,
      );
      json = { type: "object", properties: {}, required: [] };
    }

    json.$schema = "https://json-schema.org/draft/2020-12/schema";

    return json as McpJsonSchema;
  }

  /**
   * Convert a single property schema to JSON Schema format (zod-native).
   */
  protected propertyToJsonSchema(schema: ZType): Record<string, unknown> {
    try {
      const json: any = z.toJSONSchema(schema);
      json.$schema = undefined;
      return json;
    } catch (error) {
      this.log.warn(
        `Tool '${this.name}': result schema cannot be expressed as JSON Schema, advertising a string`,
        error,
      );
      return { type: "string" };
    }
  }
}

$tool[KIND] = ToolPrimitive;
