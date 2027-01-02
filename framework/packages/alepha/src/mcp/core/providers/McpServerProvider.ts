import {
  $hook,
  $inject,
  AbortedError,
  ActionToolSchema,
  Alepha,
  AlephaError,
  type RuntimeRuleOverrides,
  RuntimeRulesProvider,
  SchemaValidationError,
  TimeoutError,
} from "alepha";
import { CryptoProvider, SecretProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $action,
  type ActionPrimitive,
  HttpError,
  ValidationError,
} from "alepha/server";
import {
  type Span,
  type SpanAttributes,
  TraceparentCodec,
  Tracer,
} from "alepha/tracing";

import {
  McpError,
  McpErrorCodes,
  McpInputRequiredSignal,
  McpInvalidParamsError,
  McpMethodNotFoundError,
  McpPromptNotFoundError,
  McpResourceNotFoundError,
  McpTaskNotFoundError,
  McpToolNotFoundError,
  McpToolOutputError,
  McpToolShortCircuitSignal,
  McpUnsupportedProtocolVersionError,
} from "../errors/McpError.ts";
import {
  createErrorResponse,
  createInternalError,
  createResponse,
  isLegacyProtocolVersion,
  JsonRpcErrorCodes,
  MCP_LEGACY_PROTOCOL_VERSION,
  McpProtocolErrorCodes,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "../helpers/jsonrpc.ts";
import { McpActionTool } from "../helpers/McpActionTool.ts";
import {
  MCP_APP_MIME_TYPE,
  MCP_APPS_EXTENSION,
  MCP_TASKS_EXTENSION,
} from "../helpers/mcpApps.ts";
import { McpElicitationSession } from "../helpers/McpElicitationSession.ts";
import { McpToolView } from "../helpers/McpToolView.ts";
import type {
  JsonRpcError,
  JsonRpcRequest,
  JsonRpcResponse,
  McpCacheHints,
  McpCapabilities,
  McpClientInfo,
  McpCompletionArgument,
  McpCompletionRef,
  McpCompletionResult,
  McpContent,
  McpContext,
  McpDiscoverResult,
  McpInitializeResult,
  McpPromptDescriptor,
  McpPromptGetResult,
  McpPromptMessage,
  McpInputRequiredResult,
  McpRequestMeta,
  McpResourceContent,
  McpResourceDescriptor,
  McpResourceReadResult,
  McpResourceTemplateDescriptor,
  McpIcon,
  McpServerInfo,
  McpToolCallResult,
  McpToolDescriptor,
} from "../interfaces/McpTypes.ts";
import type { PromptPrimitive } from "../primitives/$prompt.ts";
import type { ResourcePrimitive } from "../primitives/$resource.ts";
import type { ResourceTemplatePrimitive } from "../primitives/$resourceTemplate.ts";
import type { ToolPrimitive } from "../primitives/$tool.ts";
import {
  type McpTaskRun,
  type McpTaskState,
  McpTaskStore,
} from "./McpTaskStore.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Core MCP server provider that handles protocol messages.
 *
 * This provider maintains registries of tools, resources, and prompts,
 * and routes incoming JSON-RPC requests to the appropriate handlers.
 *
 * It is transport-agnostic - actual communication is handled by
 * transport providers like StreamableHttpMcpTransport.
 */
export class McpServerProvider {
  /**
   * Stable id, so the container can tell whether the MCP server is
   * registered without importing this module (#Q3406).
   */
  public static readonly id: string = "alepha.mcp.McpServerProvider";

  /**
   * The JSON-RPC codes that say the CALLER got it wrong: a malformed
   * request, an unknown method, tool, resource or prompt, invalid params, a
   * header or protocol version the server refuses, or a missing credential
   * or permission. Answered, and logged as a warning: an error-level entry
   * becomes an error group in an app that reports its errors, and a stale
   * client calling a removed tool is no fault of the server (#Q5126).
   */
  public static readonly CALLER_FAULT_CODES: ReadonlySet<number> = new Set([
    JsonRpcErrorCodes.PARSE_ERROR,
    JsonRpcErrorCodes.INVALID_REQUEST,
    JsonRpcErrorCodes.METHOD_NOT_FOUND,
    JsonRpcErrorCodes.INVALID_PARAMS,
    McpProtocolErrorCodes.HEADER_MISMATCH,
    McpProtocolErrorCodes.MISSING_REQUIRED_CLIENT_CAPABILITY,
    McpProtocolErrorCodes.UNSUPPORTED_PROTOCOL_VERSION,
    McpErrorCodes.UNAUTHORIZED,
    McpErrorCodes.FORBIDDEN,
  ]);

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly secrets = $inject(SecretProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly tracer = $inject(Tracer);
  protected readonly traceparentCodec = $inject(TraceparentCodec);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);

  protected readonly actionToolSchema = $inject(ActionToolSchema);

  protected readonly tools = new Map<string, ToolPrimitive<any>>();

  /**
   * The `$action({ mcp })`s served as tools, found at configure. Kept apart
   * from {@link tools}: `getTools()` and `getTool()` keep returning `$tool`s.
   */
  protected readonly actionTools = new Map<string, McpActionTool>();
  protected readonly resources = new Map<string, ResourcePrimitive>();
  protected readonly resourceTemplates = new Map<
    string,
    ResourceTemplatePrimitive<any>
  >();
  protected readonly prompts = new Map<string, PromptPrimitive<any>>();

  /**
   * The views of `$tool({ ui: { view } })`, by their `ui://` URI: listed and
   * read with the resources.
   */
  protected readonly views = new Map<string, McpToolView>();

  /**
   * Requests currently being handled, so `notifications/cancelled` can reach
   * them. Keyed by `[clientKey, id]`, see {@link McpContext.clientKey}.
   */
  protected readonly inFlight = new Map<string, AbortController>();

  /**
   * Server identity returned during `initialize`, and the name and icon a
   * client shows in its connector list.
   *
   * By default it is the app's own: `name` is the app's baked name
   * (`alepha.meta.name`), `title` that name in title case, `version` the
   * app's version, and, when `PUBLIC_URL` is set, `websiteUrl` is that URL
   * and `icons` the favicon the build found in `public/`, as an absolute URL
   * (a relative one does not resolve on the client). With no build to name
   * the app (vitest, a `tsx` script) it is `alepha-mcp` `1.0.0`.
   *
   * Assign it to say something else, e.g. `mcpServer.serverInfo = { name:
   * "lore", title: "Lore", version: "0.20.3", description: "..." }`: what you
   * assign is sent as it is, nothing derived is merged in.
   */
  public get serverInfo(): McpServerInfo {
    return this.assignedServerInfo ?? this.defaultServerInfo();
  }

  public set serverInfo(value: McpServerInfo) {
    this.assignedServerInfo = value;
  }

  /**
   * What the app assigned to {@link serverInfo}, if anything.
   */
  protected assignedServerInfo?: McpServerInfo;

  /**
   * The identity derived from the app, see {@link serverInfo}. Read per
   * call: the favicon is known only once the SSR manifest is loaded, and
   * `PUBLIC_URL` may arrive on a Worker binding after `create()`.
   */
  protected defaultServerInfo(): McpServerInfo {
    const meta = this.alepha.meta;
    // "unknown" is the fallback meta of code no build produced (vitest, tsx).
    const named = !!meta.name && meta.name !== "unknown";
    const info: McpServerInfo = named
      ? {
          name: meta.name,
          title: this.titleCase(meta.name),
          version: meta.version,
        }
      : { name: "alepha-mcp", version: "1.0.0" };

    const publicUrl = String(this.alepha.env.PUBLIC_URL ?? "").replace(
      /\/+$/,
      "",
    );
    if (!/^https?:\/\//.test(publicUrl)) {
      return info;
    }
    info.websiteUrl = publicUrl;
    const icon = this.favicon(publicUrl);
    if (icon) {
      info.icons = [icon];
    }
    return info;
  }

  /**
   * The favicon the build detected, as an absolute icon. `alepha build` and
   * `alepha dev` record it in the SSR manifest as `"<mime>:<path>"`
   * (`"image/svg+xml:/favicon.svg"`); read by key so this module does not
   * import the React one that owns it.
   */
  protected favicon(publicUrl: string): McpIcon | undefined {
    const manifest = this.alepha.store.get(
      "alepha.react.ssr.manifest" as any,
    ) as { favicon?: string } | undefined;
    const favicon = manifest?.favicon;
    const colon = favicon?.indexOf(":") ?? -1;
    if (!favicon || colon < 1) {
      return undefined;
    }
    const mimeType = favicon.slice(0, colon);
    const path = favicon.slice(colon + 1);
    return {
      src: `${publicUrl}${path.startsWith("/") ? path : `/${path}`}`,
      mimeType,
      // A scalable icon is any size; a raster favicon's size is unknown.
      ...(mimeType === "image/svg+xml" ? { sizes: ["any"] } : {}),
    };
  }

  /**
   * How to use this server, in a few sentences for the agent: where to start,
   * what the tools are for, what to avoid. Sent as `instructions` on
   * `server/discover` and on the legacy `initialize`; omitted when empty.
   *
   * Set it the same way as {@link serverInfo}, by assignment at configure
   * time. Keep it short: a client may inject it into every conversation.
   */
  public instructions = "";

  /**
   * How long, in milliseconds, a sealed MRTR `requestState` stays valid: the
   * time a user has to answer an elicitation before the client's retry is
   * refused with `-32602`.
   */
  public requestStateTtl = 600_000;

  /**
   * Maximum number of entries returned by one `tools/list`, `resources/list`,
   * `resources/templates/list` or `prompts/list` call. Beyond it the response
   * carries a `nextCursor` the client passes back to fetch the next page.
   *
   * The default is deliberately above what a typical server registers, so
   * turning pagination on changed nothing for anyone already shipping. Lower
   * it when the descriptor blob is what you are trying to keep out of the
   * model's context — that is the knob, not the default. `0` disables paging
   * and always returns everything.
   */
  public pageSize = 100;

  /**
   * Maximum number of candidates returned by one `completion/complete`. Beyond
   * it the response reports `hasMore: true` and the real `total`, so a picker
   * can tell the user to keep typing.
   */
  public completionLimit = 100;

  /**
   * The protocol revisions this server serves, highest preference first.
   *
   * **This list is the switch for the modern protocol.** The modern path
   * (2026-07-28: per-request `_meta`, `server/discover`, no handshake) is on
   * exactly when it holds a modern version, and off otherwise. There is no
   * separate flag, because a flag and a version list can disagree, and
   * advertising a revision the server does not serve is precisely that
   * disagreement.
   *
   * While the modern path is off, a request is always served as legacy and an
   * unsupported `MCP-Protocol-Version` gets a plain non-JSON-RPC 400: the
   * answer that makes a dual-era client fall back to `initialize`.
   *
   * ```ts
   * mcpServer.protocolVersions = [
   *   ...MODERN_PROTOCOL_VERSIONS,
   *   ...LEGACY_PROTOCOL_VERSIONS,
   * ];
   * ```
   */
  public protocolVersions: string[] = [...SUPPORTED_PROTOCOL_VERSIONS];

  /**
   * Caching hints on the `tools/list`, `prompts/list`, `resources/list` and
   * `resources/templates/list` results sent to a modern client (spec
   * 2026-07-28 `ttlMs` / `cacheScope`). Every page of a list carries the same
   * hints.
   *
   * `"public"` because the registries are filled once at start and every
   * caller gets the same list. Five minutes bounds how long a client keeps a
   * list from before a deploy: there is no `listChanged` notification to
   * invalidate it sooner. A server that filters a list per caller (by
   * overriding a list handler or subscribing to `mcp:tool:list:before`) must
   * switch this to `"private"`, or a shared cache may hand one user's
   * list to another.
   */
  public listCache: McpCacheHints = { ttlMs: 300_000, cacheScope: "public" };

  /**
   * Caching hints on the `server/discover` result (spec 2026-07-28). Public
   * and five minutes, for the same reasons as {@link listCache}: versions and
   * capabilities are the same for every caller and change only with a deploy.
   */
  public discoverCache: McpCacheHints = {
    ttlMs: 300_000,
    cacheScope: "public",
  };

  /**
   * How long a task and its result are kept, from its creation, unless its
   * tool names its own (`$tool({ task: { ttlMs } })`). One hour.
   */
  public taskTtlMs = 3_600_000;

  /**
   * How often a client is told to poll a task (`pollIntervalMs`).
   */
  public taskPollIntervalMs = 1_000;

  /**
   * The extensions this server declares under `capabilities.extensions`,
   * keyed by id. See {@link registerExtension}.
   */
  protected readonly extensions = new Map<string, Record<string, unknown>>();

  // -----------------------------------------------------------------------------------------------------------------
  // Registration Methods
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * Declare an MCP extension (2026-07-28 `capabilities.extensions`), such as
   * `io.modelcontextprotocol/ui`, with its settings. Listed by
   * `server/discover` and `initialize`. Registering an id again replaces its
   * settings: an extension is declared once, whoever asks for it first.
   */
  public registerExtension(
    id: string,
    settings: Record<string, unknown> = {},
  ): void {
    this.log.trace(`Registering MCP extension: ${id}`);
    this.extensions.set(id, settings);
  }

  /**
   * Whether this server declares an extension.
   */
  public hasExtension(id: string): boolean {
    return this.extensions.has(id);
  }

  /**
   * What the client of a request declared for an extension:
   *
   * - its **settings object**, when it declared the extension;
   * - `false`, when its capabilities are known and do not declare it;
   * - `undefined`, when they cannot be known: a legacy HTTP request carries
   *   none, and nothing ties it to the `initialize` that declared them.
   *
   * A modern request's capabilities come from its `_meta`, on either
   * transport; a legacy stdio request's from its connection's `initialize`,
   * kept by `StdioMcpTransport`. Takes the {@link McpContext} a handler
   * already receives.
   */
  public clientExtension(
    context: McpContext | undefined,
    id: string,
  ): Record<string, unknown> | false | undefined {
    const capabilities = context?.clientCapabilities;
    if (!this.isPlainObject(capabilities)) {
      return undefined;
    }
    const extensions = capabilities.extensions;
    const settings = this.isPlainObject(extensions)
      ? extensions[id]
      : undefined;
    return this.isPlainObject(settings) ? settings : false;
  }

  /**
   * Register a tool with the MCP server.
   */
  public registerTool(tool: ToolPrimitive<any>): void {
    this.log.trace(`Registering MCP tool: ${tool.name}`);
    this.runtimeRules.assertOverrides(
      `mcp tool ${tool.name}`,
      tool.options.rules,
    );
    this.assertUnregistered(this.tools, tool.name, "tool");
    this.assertUnregistered(this.actionTools, tool.name, "tool");
    this.tools.set(tool.name, tool);
  }

  /**
   * Serve every `$action` declaring `mcp` as a tool, at configure: after
   * every class is wired, so a name clash with a `$tool` fails at start.
   */
  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      for (const action of this.alepha.primitives($action)) {
        if (!action.options.mcp || action.options.disabled) {
          continue;
        }
        this.registerAction(action);
      }
      // Tasks need somewhere durable to live: with no store, the extension
      // is not declared and every tool answers plainly.
      if (this.taskStore()) {
        this.registerExtension(MCP_TASKS_EXTENSION, {});
      }
    },
  });

  /**
   * The bound `McpTaskStore`, or `undefined` when the app bound none.
   */
  protected taskStore(): McpTaskStore | undefined {
    return this.alepha.has(McpTaskStore)
      ? this.alepha.inject(McpTaskStore)
      : undefined;
  }

  /**
   * Whether the classes a build list declared for the MCP surface exist.
   */
  protected materialized = false;

  /**
   * Creates, once, every class the build list names for the MCP surface and
   * the process declared without creating (#Q3406): `tools/list` needs every
   * tool's schema, so the first MCP request pays for the whole MCP surface,
   * and nothing else ever does. Their `$tool`, `$resource` and `$prompt`
   * register themselves as they are created; an `$action` declaring `mcp` is
   * served here, as `configure` serves the ones created at boot.
   */
  protected materialize(): void {
    if (this.materialized) {
      return;
    }
    this.materialized = true;
    const surface = this.alepha.surface;
    if (!surface) {
      return;
    }
    const keys = new Set(
      [...surface.tools, ...surface.resources, ...surface.prompts].map(
        (row) => row.class,
      ),
    );
    for (const row of surface.actions) {
      if (row.mcp) {
        keys.add(row.class);
      }
    }
    const existing = new Set(this.alepha.primitives($action));
    for (const key of keys) {
      const service = this.alepha.declaredByKey(key);
      if (service) {
        this.alepha.inject(service);
      }
    }
    for (const action of this.alepha.primitives($action)) {
      if (
        existing.has(action) ||
        !action.options.mcp ||
        action.options.disabled ||
        this.actionTools.has(action.name)
      ) {
        continue;
      }
      this.registerAction(action);
    }
  }

  /**
   * Serve one action as a tool, its descriptor built by `ActionToolSchema`,
   * the converter `$ai` uses too.
   */
  public registerAction(action: ActionPrimitive<any>): void {
    const tool = new McpActionTool(
      action,
      this.actionToolSchema.fromAction(action),
    );
    this.log.trace(`Registering MCP tool from action: ${tool.name}`);
    this.runtimeRules.assertOverrides(`mcp tool ${tool.name}`, tool.rules);
    this.assertUnregistered(this.tools, tool.name, "tool");
    this.assertUnregistered(this.actionTools, tool.name, "tool");
    this.actionTools.set(tool.name, tool);
  }

  /**
   * The actions served as tools.
   */
  public getActionTools(): McpActionTool[] {
    this.materialize();
    return Array.from(this.actionTools.values());
  }

  /**
   * Register a resource with the MCP server.
   */
  public registerResource(resource: ResourcePrimitive): void {
    this.log.trace(`Registering MCP resource: ${resource.uri}`);
    this.assertUnregistered(this.resources, resource.uri, "resource");
    this.assertUnregistered(this.views, resource.uri, "resource");
    this.resources.set(resource.uri, resource);
    if (resource.isUi) {
      this.declareApps();
    }
  }

  /**
   * Register the view of a `$tool({ ui: { view } })`, served under its
   * `ui://` URI like a resource.
   */
  public registerView(view: McpToolView): void {
    this.log.trace(`Registering MCP view: ${view.uri}`);
    this.assertUnregistered(this.resources, view.uri, "resource");
    this.assertUnregistered(this.views, view.uri, "resource");
    this.views.set(view.uri, view);
    this.declareApps();
  }

  /**
   * The views of the tools that have one.
   */
  public getViews(): McpToolView[] {
    this.materialize();
    return Array.from(this.views.values());
  }

  /**
   * The MCP Apps extension is declared by the first view a server has.
   */
  protected declareApps(): void {
    if (!this.hasExtension(MCP_APPS_EXTENSION)) {
      this.registerExtension(MCP_APPS_EXTENSION, {
        mimeTypes: [MCP_APP_MIME_TYPE],
      });
    }
  }

  /**
   * Register a resource template with the MCP server.
   */
  public registerResourceTemplate(
    template: ResourceTemplatePrimitive<any>,
  ): void {
    this.log.trace(
      `Registering MCP resource template: ${template.uriTemplate}`,
    );
    this.assertUnregistered(
      this.resourceTemplates,
      template.uriTemplate,
      "resource template",
    );
    this.resourceTemplates.set(template.uriTemplate, template);
  }

  /**
   * Register a prompt with the MCP server.
   */
  public registerPrompt(prompt: PromptPrimitive<any>): void {
    this.log.trace(`Registering MCP prompt: ${prompt.name}`);
    this.assertUnregistered(this.prompts, prompt.name, "prompt");
    this.prompts.set(prompt.name, prompt);
  }

  /**
   * Two primitives under one key used to be a silent overwrite: the second
   * class to register won and the first tool simply disappeared from the
   * list. The same name on two classes is a wiring mistake, and a boot-time
   * error is the only place it can be caught.
   */
  protected assertUnregistered(
    registry: Map<string, unknown>,
    key: string,
    kind: string,
  ): void {
    if (registry.has(key)) {
      throw new AlephaError(`MCP ${kind} '${key}' is registered twice`);
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Getters
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * Get the server capabilities based on registered primitives.
   */
  public getCapabilities(): McpCapabilities {
    this.materialize();
    return {
      tools: this.tools.size > 0 || this.actionTools.size > 0 ? {} : undefined,
      // Templates live under the same capability as concrete resources —
      // `resources/templates/list` is part of the resources surface, so a
      // server offering only templates still declares `resources`.
      resources:
        this.resources.size > 0 ||
        this.resourceTemplates.size > 0 ||
        this.views.size > 0
          ? {}
          : undefined,
      prompts: this.prompts.size > 0 ? {} : undefined,
      // Gated on a handler actually existing, the same way the three above are
      // gated on a non-empty registry. A `completions` capability backed by
      // nothing would have every client offering an autocomplete that always
      // comes back empty.
      completions: this.hasCompletions() ? {} : undefined,
      extensions:
        this.extensions.size > 0
          ? Object.fromEntries(this.extensions)
          : undefined,
    };
  }

  /**
   * Whether any prompt or resource template can answer `completion/complete`.
   */
  protected hasCompletions(): boolean {
    for (const prompt of this.prompts.values()) {
      if (prompt.hasCompletion()) return true;
    }
    for (const template of this.resourceTemplates.values()) {
      if (template.hasCompletion()) return true;
    }
    return false;
  }

  /**
   * Get all registered tools.
   */
  public getTools(): ToolPrimitive<any>[] {
    this.materialize();
    return Array.from(this.tools.values());
  }

  /**
   * Get all registered resources.
   */
  public getResources(): ResourcePrimitive[] {
    this.materialize();
    return Array.from(this.resources.values());
  }

  /**
   * Get all registered resource templates.
   */
  public getResourceTemplates(): ResourceTemplatePrimitive<any>[] {
    this.materialize();
    return Array.from(this.resourceTemplates.values());
  }

  /**
   * Get all registered prompts.
   */
  public getPrompts(): PromptPrimitive<any>[] {
    this.materialize();
    return Array.from(this.prompts.values());
  }

  /**
   * Get a tool by name.
   */
  public getTool(name: string): ToolPrimitive<any> | undefined {
    this.materialize();
    return this.tools.get(name);
  }

  /**
   * Get a resource by URI.
   */
  public getResource(uri: string): ResourcePrimitive | undefined {
    this.materialize();
    return this.resources.get(uri);
  }

  /**
   * Get a prompt by name.
   */
  public getPrompt(name: string): PromptPrimitive<any> | undefined {
    this.materialize();
    return this.prompts.get(name);
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Protocol Eras
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * Whether the modern protocol is on: {@link protocolVersions} holds at least
   * one modern version.
   */
  public isModernEnabled(): boolean {
    return this.protocolVersions.some((v) => !isLegacyProtocolVersion(v));
  }

  /**
   * {@link protocolVersions}, modern versions first, each era in its own order.
   * What `server/discover` and `-32022` advertise.
   */
  public getSupportedVersions(): string[] {
    return [
      ...this.protocolVersions.filter((v) => !isLegacyProtocolVersion(v)),
      ...this.protocolVersions.filter((v) => isLegacyProtocolVersion(v)),
    ];
  }

  /**
   * Decide which era a request belongs to, from the request alone.
   *
   * The spec lets a dual-era server choose "from how the client opens", but
   * this server keeps no session and this provider is a process-global
   * singleton: it cannot remember who sent `initialize`. So the rule is
   * applied to each request on its own:
   *
   * - **Modern** iff `_meta["io.modelcontextprotocol/protocolVersion"]` or the
   *   `MCP-Protocol-Version` header names a version outside
   *   `LEGACY_PROTOCOL_VERSIONS`. An unknown future version is modern too, and
   *   gets the modern `-32022`.
   * - **Legacy** otherwise, and `initialize` always: served exactly as before.
   *
   * Returns the request's modern metadata, or `undefined` for a legacy
   * request. Always `undefined` while the modern path is off
   * ({@link isModernEnabled}): modern `_meta` is then ignored, as it was
   * before this server knew about it.
   *
   * Public because a transport needs the answer before it dispatches: an HTTP
   * status is decided before a response stream opens.
   */
  public resolveModernRequest(
    request: JsonRpcRequest,
    headers?: Record<string, string | string[] | undefined>,
  ): McpRequestMeta | undefined {
    if (request.method === "initialize" || !this.isModernEnabled()) {
      return undefined;
    }

    const meta = this.requestMeta(request);
    const metaVersion = meta?.["io.modelcontextprotocol/protocolVersion"];
    const headerRaw = headers?.["mcp-protocol-version"];
    const headerVersion = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;

    const protocolVersion = [metaVersion, headerVersion].find(
      (v): v is string =>
        typeof v === "string" && v.length > 0 && !isLegacyProtocolVersion(v),
    );
    if (protocolVersion === undefined) {
      return undefined;
    }

    const clientInfo = meta?.["io.modelcontextprotocol/clientInfo"];
    const clientCapabilities =
      meta?.["io.modelcontextprotocol/clientCapabilities"];
    return {
      protocolVersion,
      clientInfo: this.isPlainObject(clientInfo)
        ? (clientInfo as unknown as McpClientInfo)
        : undefined,
      clientCapabilities: this.isPlainObject(clientCapabilities)
        ? clientCapabilities
        : {},
    };
  }

  /**
   * Why a modern request cannot be served at all, before it is routed: a
   * protocol version outside {@link protocolVersions} (-32022), or a missing
   * `io.modelcontextprotocol/clientCapabilities` (-32602), which 2026-07-28
   * makes a required request `_meta` field. `undefined` when it can be.
   *
   * The capabilities are read from the raw request rather than from `modern`:
   * {@link resolveModernRequest} stays a pure reader and defaults them to
   * `{}`, so only the request can tell "declared nothing" from "said nothing".
   * A present value that is not an object (an array, a string) is refused the
   * same way.
   *
   * Public for the same reason as {@link resolveModernRequest}: the HTTP
   * transport answers these with a 400, and has to know before it opens a
   * response stream.
   */
  public checkModernRequest(
    modern: McpRequestMeta,
    request: JsonRpcRequest,
  ): McpError | undefined {
    if (!this.protocolVersions.includes(modern.protocolVersion)) {
      return new McpUnsupportedProtocolVersionError({
        rpcData: {
          supported: this.getSupportedVersions(),
          requested: modern.protocolVersion,
        },
      });
    }
    const declared =
      this.requestMeta(request)?.["io.modelcontextprotocol/clientCapabilities"];
    if (!this.isPlainObject(declared)) {
      return new McpInvalidParamsError(
        declared === undefined
          ? "Invalid params: missing required _meta field io.modelcontextprotocol/clientCapabilities"
          : "Invalid params: _meta field io.modelcontextprotocol/clientCapabilities must be an object",
      );
    }
    return undefined;
  }

  /**
   * The permissions the target of a request declares through `$secure`,
   * evaluated before dispatch. `tools/call` only: `$resource`, `$resourceTemplate`
   * and `$prompt` take no middlewares, so they declare none. Empty when
   * nothing is declared or the target does not exist (routing answers that).
   */
  public requiredPermissions(request: JsonRpcRequest): string[] {
    this.materialize();
    if (request.method !== "tools/call") {
      return [];
    }
    const name = request.params?.name;
    if (typeof name !== "string") {
      return [];
    }
    return (
      this.tools.get(name)?.requiredPermissions ??
      this.actionTools.get(name)?.requiredPermissions ??
      []
    );
  }

  /**
   * Whether this server implements a request method in the given era.
   *
   * 2026-07-28 removed `ping` (and `initialize`, which is legacy by
   * definition) and added `server/discover`; everything else is shared. A
   * modern request for a method outside this answers `-32601`, which the HTTP
   * transport sends as 404 and decides before a response stream opens.
   *
   * A subclass that adds a method to {@link handleRequest} adds it here too.
   */
  public handlesMethod(method: string, modern: boolean): boolean {
    switch (method) {
      case "tools/list":
      case "tools/call":
      case "resources/list":
      case "resources/templates/list":
      case "resources/read":
      case "prompts/list":
      case "prompts/get":
      case "completion/complete":
        return true;
      case "server/discover":
        return modern;
      // The Tasks extension: modern only, and only with a store.
      case "tasks/get":
      case "tasks/update":
      case "tasks/cancel":
        return modern && this.hasExtension(MCP_TASKS_EXTENSION);
      case "initialize":
      case "ping":
        return !modern;
      default:
        return false;
    }
  }

  /**
   * A request's `params._meta`, when it is an object.
   */
  protected requestMeta(
    request: JsonRpcRequest,
  ): Record<string, unknown> | undefined {
    const meta = request.params?._meta;
    return this.isPlainObject(meta) ? meta : undefined;
  }

  protected isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Message Handling
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * Handle an incoming JSON-RPC request.
   *
   * @param request - The parsed JSON-RPC request
   * @param context - Optional context from the transport layer (headers, auth, etc.)
   * @returns The JSON-RPC response, or null for notifications
   */
  public async handleMessage(
    request: JsonRpcRequest,
    context?: McpContext,
  ): Promise<JsonRpcResponse | null> {
    this.materialize();
    const id = request.id;

    // Notifications have no id and expect no response
    if (id === undefined) {
      await this.handleNotification(request, context);
      return null;
    }

    // Decided here, from the request, and written over whatever the caller
    // put in the context: on a legacy request the version and the client's
    // identity stay undefined, and its capabilities are the ones the
    // transport kept from `initialize` (legacy stdio), or none.
    const modern = this.resolveModernRequest(request, context?.headers);
    if (modern) {
      const rejection = this.checkModernRequest(modern, request);
      if (rejection) {
        return createErrorResponse(id, this.toJsonRpcError(rejection));
      }
    }

    const key = this.inFlightKey(context?.clientKey, id);
    const controller = new AbortController();
    // Registered only under a real client key, and never over a request
    // already running under the same one: a second request reusing a live id
    // would otherwise take the first one's slot, and its `finally` would
    // delete it (#Q2513).
    const cancellable = key !== undefined && !this.inFlight.has(key);
    if (cancellable) {
      this.inFlight.set(key, controller);
    }

    // The call runs under the protocol's cancellation composed with the
    // ambient signal it already runs inside (the HTTP request's disconnect),
    // so everything the tool calls inherits both (#E85). `McpContext.signal`
    // is that same object.
    let signal = controller.signal;
    let session: McpElicitationSession | undefined;
    try {
      session = await this.openElicitation(request, modern, context);
      const result = await this.alepha.context.withSignal(
        controller.signal,
        () => {
          if (this.alepha.context.als) {
            signal = this.alepha.context.signal;
          }
          return this.traced(request, context, modern, () =>
            this.handleRequest(request, {
              ...context,
              signal,
              protocolVersion: modern?.protocolVersion,
              clientInfo: modern?.clientInfo,
              clientCapabilities: modern
                ? modern.clientCapabilities
                : context?.clientCapabilities,
              ...(session ? { elicit: session.elicit as never } : {}),
            }),
          );
        },
      );
      // The client has withdrawn the request. Answering it now would be a
      // response to a question nobody is listening for any more — and per
      // spec the cancelled request's response MUST NOT be sent.
      if (signal.aborted) {
        return null;
      }
      return createResponse(
        id,
        modern ? this.toModernResult(request, result) : result,
      );
    } catch (error) {
      if (signal.aborted) {
        this.log.debug("MCP request aborted by client", { id });
        return null;
      }
      if (error instanceof McpInputRequiredSignal && session) {
        return createResponse(
          id,
          await this.toInputRequiredResult(request, context, session, error),
        );
      }
      this.logFailure(error);
      // Preserve error code from McpError instances
      if (error instanceof McpError) {
        return createErrorResponse(id, this.toJsonRpcError(error));
      }
      // A schema failure is the CALLER's fault, so it is -32602 Invalid
      // params, not -32603 Internal error. Prompts and resources validate
      // their arguments here and every failure used to surface as an internal
      // error, telling the model nothing it could act on. (Tools take a
      // different route: SEP-1303 returns them as tool execution errors so
      // the model can self-correct.)
      if (error instanceof SchemaValidationError) {
        const invalid = new McpInvalidParamsError(
          `Invalid params: ${error.data.message ?? error.message}` +
            (error.data.path ? ` at ${error.data.path}` : ""),
        );
        return createErrorResponse(id, {
          code: invalid.data.code,
          message: invalid.message,
        });
      }
      return createErrorResponse(
        id,
        createInternalError((error as Error).message),
      );
    } finally {
      if (cancellable) {
        this.inFlight.delete(key);
      }
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Tracing
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * The methods that open an MCP span: the three that run an application
   * handler. Lists, `server/discover` and `completion/complete` stay inside
   * whatever span they arrive in.
   */
  protected readonly tracedMethods = new Set([
    "tools/call",
    "resources/read",
    "prompts/get",
  ]);

  /**
   * Run a request's handler inside its MCP span, named and attributed after
   * the OpenTelemetry MCP semantic conventions: `{mcp.method.name} {target}`,
   * kind `server`, the target being the tool or the prompt name (a resource
   * URI stays an attribute, never the name: it is high-cardinality).
   *
   * Where the span hangs (both eras, both transports):
   *
   * - an HTTP `traceparent` header: a child of the request's root, which the
   *   router already continued from that header. **The header wins** over
   *   `_meta`;
   * - `_meta.traceparent` and no header: a root continuing the caller's
   *   trace, linked to the span the request arrived in (the HTTP request's
   *   root; nothing on stdio);
   * - neither: a child of the active span, or a new trace.
   *
   * A malformed `_meta.traceparent` is ignored (the codec parses nothing
   * from it). `tracestate` and `baggage` are ignored: the tracer carries
   * neither.
   */
  protected traced<R>(
    request: JsonRpcRequest,
    context: McpContext | undefined,
    modern: McpRequestMeta | undefined,
    fn: () => Promise<R>,
  ): Promise<R> {
    if (!this.tracedMethods.has(request.method)) {
      return fn();
    }
    const header = context?.headers?.traceparent;
    const raw = header ? undefined : this.requestMeta(request)?.traceparent;
    // A malformed value is ignored, as if absent: the span then stays a
    // child of the request it arrived in rather than starting a new trace.
    const fromMeta =
      typeof raw === "string" && this.traceparentCodec.parse(raw)
        ? raw
        : undefined;
    if (!this.tracer.recording && fromMeta === undefined) {
      return fn();
    }

    const target =
      request.method === "resources/read" ? undefined : request.params?.name;
    const name =
      typeof target === "string" && target
        ? `${request.method} ${target}`
        : request.method;
    const options = {
      kind: "server" as const,
      attributes: this.spanAttributes(request, modern),
    };
    const run = (span: Span) => this.settleSpan(span, fn);
    const outcome =
      typeof fromMeta === "string"
        ? this.tracer.startRoot(
            name,
            {
              ...options,
              traceparent: fromMeta,
              linkTo: [this.tracer.traceparent()],
            },
            run,
          )
        : this.tracer.startSpan(name, options, run);
    // An unanswered `elicit` leaves the span as a result, so the tracer does
    // not record it as a failure, and is thrown again out here.
    return outcome.then((it) => {
      if ("inputRequired" in it) {
        throw it.inputRequired;
      }
      return it.value;
    });
  }

  /**
   * The span's attributes known before the handler runs.
   */
  protected spanAttributes(
    request: JsonRpcRequest,
    modern: McpRequestMeta | undefined,
  ): SpanAttributes {
    const attributes: SpanAttributes = {
      "mcp.method.name": request.method,
    };
    if (request.id !== undefined && request.id !== null) {
      attributes["jsonrpc.request.id"] = String(request.id);
    }
    if (modern) {
      attributes["mcp.protocol.version"] = modern.protocolVersion;
    }
    const name = request.params?.name;
    const uri = request.params?.uri;
    if (request.method === "tools/call" && typeof name === "string") {
      attributes["gen_ai.tool.name"] = name;
      attributes["gen_ai.operation.name"] = "execute_tool";
    } else if (request.method === "prompts/get" && typeof name === "string") {
      attributes["gen_ai.prompt.name"] = name;
    } else if (request.method === "resources/read" && typeof uri === "string") {
      attributes["mcp.resource.uri"] = uri;
    }
    return attributes;
  }

  /**
   * Run the handler, and record how it ended on the span: `error.type` and
   * `rpc.status_code` for a JSON-RPC error, `error.type: "tool_error"` for a
   * tool's `isError` result. An unanswered `elicit` is not a failure: the
   * call goes on in its retry.
   */
  protected async settleSpan<R>(
    span: Span,
    fn: () => Promise<R>,
  ): Promise<{ value: R } | { inputRequired: McpInputRequiredSignal }> {
    try {
      const value = await fn();
      if (
        span.recording &&
        this.isPlainObject(value) &&
        value.isError === true
      ) {
        span.setAttribute("error.type", "tool_error");
        span.setStatus("error");
      }
      return { value };
    } catch (error) {
      if (error instanceof McpInputRequiredSignal) {
        span.setAttribute("mcp.input_required", true);
        return { inputRequired: error };
      }
      if (span.recording && error instanceof McpError) {
        span.setAttribute("rpc.status_code", String(error.data.code));
        span.setAttribute("error.type", String(error.data.code));
      }
      throw error;
    }
  }

  /**
   * Shape a handler's result for a modern request (spec 2026-07-28): the one
   * place the result envelope is decided, so handlers stay era-blind.
   *
   * - `resultType: "complete"` on every result, a tool's `isError` result
   *   included (it is a result, not a JSON-RPC error; errors carry none).
   * - `ttlMs` and `cacheScope` on the six cacheable results.
   * - `_meta["io.modelcontextprotocol/serverInfo"]`, since there is no
   *   `initialize` result left to carry the server's identity. Merged into a
   *   `_meta` the result already has (a raw tool result may bring one), never
   *   replacing it.
   *
   * Never applied to a legacy request, whose result stays exactly what it
   * always was.
   */
  protected toModernResult(
    request: JsonRpcRequest,
    result: unknown,
  ): Record<string, unknown> {
    const object = this.isPlainObject(result) ? result : {};
    const meta = this.isPlainObject(object._meta) ? object._meta : {};
    return {
      ...object,
      // A tool answered as a task says so; every other result is complete.
      resultType: object.resultType === "task" ? "task" : "complete",
      ...this.cacheHintsFor(request),
      _meta: { ...meta, "io.modelcontextprotocol/serverInfo": this.serverInfo },
    };
  }

  /**
   * The caching hints a modern result of this request carries, or `undefined`
   * when its method is not cacheable.
   */
  protected cacheHintsFor(request: JsonRpcRequest): McpCacheHints | undefined {
    // An MRTR retry's result depends on the answers it carries: never cached.
    if (
      request.params?.requestState !== undefined ||
      request.params?.inputResponses !== undefined
    ) {
      return request.method === "resources/read"
        ? { ttlMs: 0, cacheScope: "private" }
        : undefined;
    }
    switch (request.method) {
      case "server/discover":
        return this.normalizeCacheHints(this.discoverCache);
      case "tools/list":
      case "prompts/list":
      case "resources/list":
      case "resources/templates/list":
        return this.normalizeCacheHints(this.listCache);
      case "resources/read": {
        const uri = request.params?.uri;
        const hints =
          typeof uri === "string"
            ? this.findReadable(uri)?.readCache
            : undefined;
        return this.normalizeCacheHints(
          hints ?? { ttlMs: 0, cacheScope: "private" },
        );
      }
      default:
        return undefined;
    }
  }

  /**
   * Hints as the spec requires them on the wire: an integer `ttlMs >= 0`, and
   * a scope that is `"private"` unless it says `"public"`. A typo fails closed.
   */
  protected normalizeCacheHints(hints: McpCacheHints): McpCacheHints {
    const ttl = Number(hints.ttlMs);
    return {
      ttlMs: Number.isFinite(ttl) && ttl > 0 ? Math.floor(ttl) : 0,
      cacheScope: hints.cacheScope === "public" ? "public" : "private",
    };
  }

  /**
   * The primitive a `resources/read` of this URI is served by: the concrete
   * resource when there is one, otherwise the first template that matches.
   * The same precedence {@link handleResourcesRead} applies.
   */
  protected findReadable(
    uri: string,
  ):
    | ResourcePrimitive
    | McpToolView
    | ResourceTemplatePrimitive<any>
    | undefined {
    const resource = this.resources.get(uri) ?? this.views.get(uri);
    if (resource) {
      return resource;
    }
    for (const template of this.resourceTemplates.values()) {
      if (template.match(uri)) {
        return template;
      }
    }
    return undefined;
  }

  /**
   * Logs a request that failed: a caller's mistake
   * ({@link CALLER_FAULT_CODES}, or arguments a schema refused) as a warning
   * with its name and message, anything else as an error with its stack.
   */
  protected logFailure(error: unknown): void {
    const callerFault =
      (error instanceof McpError &&
        McpServerProvider.CALLER_FAULT_CODES.has(error.data.code)) ||
      error instanceof SchemaValidationError;
    if (callerFault) {
      this.log.warn("MCP request refused", {
        name: (error as Error).name,
        message: (error as Error).message,
      });
      return;
    }
    this.log.error("MCP request failed", error);
  }

  /**
   * The JSON-RPC error an {@link McpError} is sent as. `data` only when the
   * error carries some, so every error that never had it keeps its exact
   * shape on the wire.
   */
  protected toJsonRpcError(error: McpError): JsonRpcError {
    return {
      code: error.data.code,
      message: error.message,
      ...(error.data.rpcData !== undefined ? { data: error.data.rpcData } : {}),
    };
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Elicitation (MRTR, spec 2026-07-28)
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * The methods whose handler may ask the user something. Never any other:
   * an `InputRequiredResult` is only valid on these three.
   */
  protected readonly elicitingMethods = new Set([
    "tools/call",
    "resources/read",
    "prompts/get",
  ]);

  /**
   * The elicitation session of a request, or `undefined` when its method
   * cannot elicit.
   *
   * A modern retry is opened here: its `requestState` must decrypt, be
   * unexpired, and name this caller, this method and these params, or the
   * request is `-32602` (never a fresh run, which would silently restart a
   * dialogue the user was half-way through). Of its `inputResponses`, only
   * the keys the previous round asked for are read; any other is ignored.
   */
  protected async openElicitation(
    request: JsonRpcRequest,
    modern: McpRequestMeta | undefined,
    context: McpContext | undefined,
  ): Promise<McpElicitationSession | undefined> {
    if (!this.elicitingMethods.has(request.method)) {
      return undefined;
    }
    const digest = await this.requestDigest(request);
    const answers: Record<string, unknown> = {};
    const state = request.params?.requestState;
    if (modern && state !== undefined) {
      const opened = await this.openRequestState(state);
      if (
        !opened ||
        opened.exp <= this.dateTime.nowMillis() ||
        opened.sub !== this.principalOf(context) ||
        opened.method !== request.method ||
        opened.digest !== digest
      ) {
        throw new McpInvalidParamsError(
          "Invalid params: requestState is invalid, expired, or belongs to another request",
        );
      }
      Object.assign(answers, opened.answers);
      const responses = request.params?.inputResponses;
      if (this.isPlainObject(responses)) {
        for (const key of opened.asked) {
          if (key in responses) {
            answers[key] = responses[key];
          }
        }
      }
    }
    return new McpElicitationSession(this.alepha, {
      modern: !!modern,
      capabilities: modern?.clientCapabilities,
      answers,
      requestDigest: digest,
    });
  }

  /**
   * The `InputRequiredResult` for a handler stopped by an unanswered
   * `elicit`: the question, and the state sealing every answer given so far.
   * No cache hints: an MRTR result is never cached.
   */
  protected async toInputRequiredResult(
    request: JsonRpcRequest,
    context: McpContext | undefined,
    session: McpElicitationSession,
    signal: McpInputRequiredSignal,
  ): Promise<McpInputRequiredResult> {
    const requestState = await this.sealRequestState({
      sub: this.principalOf(context),
      method: request.method,
      digest: await this.requestDigest(request),
      exp: this.dateTime.nowMillis() + this.requestStateTtl,
      asked: [signal.data.key],
      answers: session.resolved,
    });
    return {
      resultType: "input_required",
      inputRequests: { [signal.data.key]: signal.data.inputRequest },
      requestState,
      _meta: { "io.modelcontextprotocol/serverInfo": this.serverInfo },
    };
  }

  /**
   * Who a request runs as, for binding a `requestState` to its caller: the
   * authenticated user's id, `null` when anonymous.
   */
  protected principalOf(context: McpContext | undefined): string | null {
    const id = (context?.data as { id?: unknown } | undefined)?.id;
    return typeof id === "string" && id ? id : null;
  }

  /**
   * SHA-256 of the request's params, canonical (sorted keys), without
   * `_meta`, `inputResponses` and `requestState`: what a retry must repeat
   * exactly.
   */
  protected async requestDigest(request: JsonRpcRequest): Promise<string> {
    const {
      _meta: _m,
      inputResponses: _i,
      requestState: _s,
      ...params
    } = request.params ?? {};
    return this.crypto.hash(
      `${request.method}\n${this.canonicalJson(params)}`,
      "sha256",
    );
  }

  protected canonicalJson(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map((it) => this.canonicalJson(it)).join(",")}]`;
    }
    if (this.isPlainObject(value)) {
      return `{${Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map(
          (key) => `${JSON.stringify(key)}:${this.canonicalJson(value[key])}`,
        )
        .join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
  }

  /**
   * The key a `requestState` is sealed with: derived from the app secret,
   * with a purpose label so it never doubles as another feature's key.
   */
  protected requestStateKey(): string {
    return `${this.secrets.secretKey}:alepha.mcp.requestState`;
  }

  protected async sealRequestState(state: {
    sub: string | null;
    method: string;
    digest: string;
    exp: number;
    asked: string[];
    answers: Record<string, unknown>;
  }): Promise<string> {
    return this.crypto.encrypt(
      JSON.stringify({ v: 1, ...state }),
      this.requestStateKey(),
    );
  }

  /**
   * A sealed state's payload, or `undefined` when it does not decrypt or is
   * not one of ours.
   */
  protected async openRequestState(state: unknown): Promise<
    | {
        sub: string | null;
        method: string;
        digest: string;
        exp: number;
        asked: string[];
        answers: Record<string, unknown>;
      }
    | undefined
  > {
    if (typeof state !== "string" || state.length === 0) {
      return undefined;
    }
    try {
      const payload = JSON.parse(
        await this.crypto.decrypt(state, this.requestStateKey()),
      );
      if (
        payload?.v !== 1 ||
        typeof payload.exp !== "number" ||
        !Array.isArray(payload.asked) ||
        !this.isPlainObject(payload.answers)
      ) {
        return undefined;
      }
      return payload;
    } catch {
      return undefined;
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Cancellation
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * The slot a request is cancellable under, or `undefined` when it has no
   * client key. An unkeyed request is not cancellable: every unkeyed caller
   * would share one namespace of small sequential ids, so one of them could
   * cancel, or clobber, another's request (#Q2513).
   */
  protected inFlightKey(
    clientKey: string | undefined,
    id: string | number,
  ): string | undefined {
    // Structured, not `${clientKey}:${id}`: both parts may carry ":", and a
    // joined string let `user:a:b` + 3 and `user:a` + "b:3" share a slot. The
    // id keeps its type too, so 3 and "3" stay two requests.
    return clientKey ? JSON.stringify([clientKey, id]) : undefined;
  }

  /**
   * Abandon an in-flight request: its handler's {@link McpContext.signal} is
   * aborted and its response will be suppressed.
   *
   * Deliberately public and trigger-agnostic. `notifications/cancelled` is how
   * a 2025-11-25 client asks for this; under 2026-07-28 the trigger becomes
   * closing the SSE response stream instead. The plumbing is the same either
   * way, so a transport can call this from whichever signal it observes.
   *
   * Returns whether a matching request was actually running — an unknown id is
   * normal, not an error: the request may have completed just before the
   * cancellation arrived.
   */
  public cancelRequest(id: string | number, clientKey?: string): boolean {
    const key = this.inFlightKey(clientKey, id);
    const controller = key === undefined ? undefined : this.inFlight.get(key);
    controller?.abort(new AbortedError(`MCP request ${id} cancelled`));
    return !!controller;
  }

  /**
   * Handle a JSON-RPC request that expects a response.
   */
  protected async handleRequest(
    request: JsonRpcRequest,
    context?: McpContext,
  ): Promise<unknown> {
    const { method, params = {} } = request;

    // A method is known per era: `server/discover` only to a modern request
    // (a legacy one, or any request while the modern path is off, gets -32601,
    // exactly the answer a dual-era stdio client reads as "this server is
    // legacy"), `ping` only to a legacy one.
    if (!this.handlesMethod(method, context?.protocolVersion !== undefined)) {
      throw new McpMethodNotFoundError({ method });
    }

    switch (method) {
      case "initialize":
        this.refineRuntimeUnit(method);
        return this.handleInitialize(params);
      case "server/discover":
        this.refineRuntimeUnit(method);
        return this.handleDiscover();
      case "ping":
        this.refineRuntimeUnit(method);
        return this.handlePing();
      case "tools/list":
        this.refineRuntimeUnit(method);
        return this.handleToolsList(params, context);
      case "tools/call":
        return this.handleToolsCall(params, context);
      case "resources/list":
        this.refineRuntimeUnit(method);
        return this.handleResourcesList(params);
      case "resources/templates/list":
        this.refineRuntimeUnit(method);
        return this.handleResourceTemplatesList(params);
      case "resources/read":
        return this.handleResourcesRead(params, context);
      case "prompts/list":
        this.refineRuntimeUnit(method);
        return this.handlePromptsList(params);
      case "prompts/get":
        return this.handlePromptsGet(params, context);
      case "completion/complete":
        this.refineRuntimeUnit(method);
        return this.handleCompletionComplete(params, context);
      case "tasks/get":
        this.refineRuntimeUnit(method);
        return this.handleTasksGet(params, context);
      case "tasks/update":
        this.refineRuntimeUnit(method);
        return this.handleTasksUpdate(params, context);
      case "tasks/cancel":
        this.refineRuntimeUnit(method);
        return this.handleTasksCancel(params, context);
      default:
        throw new McpMethodNotFoundError({ method });
    }
  }

  /**
   * Refine the active HTTP request's `RuntimeUnit` with the resolved MCP
   * method and registered target (#Q5529) so `ServerRuntimeRules`,
   * `ServerEventLoopProbe` and `OrmRuntimeRules` attribute violations to the
   * specific tool, prompt, resource or protocol method rather than `POST /mcp`
   * as a whole.
   *
   * Only called with server-known method names or registered primitive names,
   * never arbitrary untrusted caller input or raw resource URIs.
   */
  protected refineRuntimeUnit(
    suffix: string,
    overrides?: RuntimeRuleOverrides,
  ): void {
    const unit = this.runtimeRules.currentUnit();
    if (!unit || unit.kind !== "request") {
      return;
    }
    const base =
      typeof unit.state.mcpBaseRoute === "string"
        ? unit.state.mcpBaseRoute
        : unit.route.replace(/\/+$/, "");
    unit.state.mcpBaseRoute = base;
    const nextRoute = `${base}/${suffix}`;
    if (unit.route !== nextRoute) {
      unit.route = nextRoute;
      unit.coldStart = this.runtimeRules.isColdStart(
        unit.method
          ? `${unit.method} ${nextRoute}`
          : `${unit.kind}:${nextRoute}`,
      );
    }
    if (overrides) {
      unit.overrides = { ...unit.overrides, ...overrides };
    }
  }

  /**
   * Normalize a registered primitive name into a single path segment free of
   * `?`, `#`, `/` and whitespace so URL scrubbers keep the refined route
   * intact (#Q5529).
   */
  protected safeUnitSegment(name: string): string {
    return (
      name
        .replace(/[?#]/g, "")
        .trim()
        .replace(/[\s/]+/g, "-") || "unknown"
    );
  }

  /**
   * Handle a notification (no response expected).
   */
  protected async handleNotification(
    request: JsonRpcRequest,
    context?: McpContext,
  ): Promise<void> {
    const { method } = request;

    switch (method) {
      case "notifications/initialized":
        this.refineRuntimeUnit(method);
        this.log.debug("MCP client initialized");
        break;
      case "notifications/cancelled": {
        this.refineRuntimeUnit(method);
        const requestId = request.params?.requestId as string | number;
        const found =
          requestId !== undefined &&
          this.cancelRequest(requestId, context?.clientKey);
        this.log.debug("MCP request cancelled", { requestId, found });
        break;
      }
      default:
        this.log.debug(`Unknown MCP notification: ${method}`);
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Protocol Handlers
  // -----------------------------------------------------------------------------------------------------------------

  protected handleInitialize(
    params: Record<string, unknown>,
  ): McpInitializeResult {
    const requested = params.protocolVersion;
    // Echo the client's version when it is a legacy one, otherwise reply with
    // our preferred legacy version. The client can then decide to retry,
    // downgrade, or disconnect.
    //
    // From the LEGACY list only, never from `protocolVersions`: `initialize`
    // is how a legacy client opens, and once a modern version is served,
    // echoing it here would tell that client it negotiated a revision whose
    // semantics it does not speak.
    const negotiated: string = isLegacyProtocolVersion(requested)
      ? (requested as string)
      : MCP_LEGACY_PROTOCOL_VERSION;

    this.log.info("MCP client initializing", {
      clientInfo: params.clientInfo,
      requestedProtocolVersion: requested,
      negotiatedProtocolVersion: negotiated,
    });

    // The negotiated version is deliberately NOT stored on this provider.
    // It was, and the transport validated the `MCP-Protocol-Version` header
    // against it — but the provider is a process-global singleton, so client
    // B's `initialize` changed what client A was checked against, and a fresh
    // Worker isolate reset it. The transport now validates against the
    // SUPPORTED set instead; see its comment.
    return {
      protocolVersion: negotiated,
      capabilities: this.getCapabilities(),
      serverInfo: this.serverInfo,
      ...(this.instructions ? { instructions: this.instructions } : {}),
    };
  }

  protected handlePing(): Record<string, never> {
    return {};
  }

  /**
   * `server/discover` (spec 2026-07-28): the versions this server serves,
   * modern first, and its capabilities. Every server MUST implement it; a
   * client may call it before anything else, and a dual-era stdio client uses
   * it as its probe.
   */
  protected handleDiscover(): McpDiscoverResult {
    return {
      supportedVersions: this.getSupportedVersions(),
      capabilities: this.getCapabilities(),
      ...(this.instructions ? { instructions: this.instructions } : {}),
    };
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Pagination
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * Encode a list position as an opaque cursor.
   *
   * Opaque is the contract: the client passes it back verbatim and never
   * constructs one. The `kind` tag is what stops a `tools/list` cursor from
   * being replayed against `prompts/list`, where the same offset addresses a
   * completely different registry.
   *
   * A positional cursor is stable because the registries are `Map`s populated
   * once at container start, so iteration order is registration order and does
   * not change between pages.
   */
  protected encodeCursor(kind: string, offset: number): string {
    return btoa(JSON.stringify({ k: kind, o: offset }));
  }

  /**
   * Resolve a client-supplied cursor back to an offset. An absent cursor is
   * page one; anything unrecognized is `-32602`, never a silent reset to page
   * one — a client looping on a cursor it mangled would otherwise never
   * terminate.
   */
  protected decodeCursor(kind: string, cursor: unknown): number {
    if (cursor === undefined || cursor === null) {
      return 0;
    }
    if (typeof cursor === "string") {
      try {
        const parsed = JSON.parse(atob(cursor));
        if (parsed?.k === kind && Number.isInteger(parsed.o) && parsed.o >= 0) {
          return parsed.o;
        }
      } catch {
        // Fall through to the single rejection below.
      }
    }
    throw new McpInvalidParamsError("Invalid params: invalid cursor");
  }

  /**
   * Slice one page out of a registry listing, and mint the cursor for the next.
   */
  protected paginateList<T>(
    kind: string,
    all: T[],
    params: Record<string, unknown>,
  ): { page: T[]; nextCursor?: string } {
    const offset = this.decodeCursor(kind, params.cursor);
    if (this.pageSize <= 0) {
      return { page: all.slice(offset) };
    }
    const page = all.slice(offset, offset + this.pageSize);
    const next = offset + page.length;
    return {
      page,
      nextCursor: next < all.length ? this.encodeCursor(kind, next) : undefined,
    };
  }

  /**
   * Read a required string out of a request's `params`.
   *
   * Without this, `params.name as string` on an absent field flows into the
   * registry lookup and comes back as "Unknown tool: undefined" — a not-found
   * error for a tool the caller never named. A missing required field is
   * `-32602 Invalid params`, and the message says which field.
   */
  protected requireStringParam(
    params: Record<string, unknown>,
    key: string,
  ): string {
    const value = params[key];
    if (typeof value !== "string" || value.length === 0) {
      throw new McpInvalidParamsError(
        `Invalid params: missing required string "${key}"`,
      );
    }
    return value;
  }

  protected async handleToolsList(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<{
    tools: McpToolDescriptor[];
    nextCursor?: string;
  }> {
    const payload = {
      tools: [
        ...Array.from(this.tools.values(), (t) => t.toDescriptor()),
        ...Array.from(this.actionTools.values(), (t) => t.descriptor),
      ],
      context,
    };
    await this.alepha.events.emit("mcp:tool:list:before", payload);
    const { page, nextCursor } = this.paginateList(
      "tools",
      payload.tools,
      params,
    );
    return { tools: page, nextCursor };
  }

  protected async handleToolsCall(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<McpToolCallResult> {
    if (typeof params.name !== "string" || params.name.length === 0) {
      this.refineRuntimeUnit("tools/call");
    }
    const name = this.requireStringParam(params, "name");
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    const tool = this.tools.get(name);
    const action = tool ? undefined : this.actionTools.get(name);
    if (action) {
      this.refineRuntimeUnit(
        `tools/${this.safeUnitSegment(action.name)}`,
        action.rules,
      );
      return this.handleActionCall(action, args, context);
    }
    if (!tool) {
      this.refineRuntimeUnit("tools/call");
      // McpToolNotFoundError is intentionally a JSON-RPC protocol error,
      // not a tool execution error — see SEP-1303 (only validation/runtime
      // failures of an existing tool are reported via isError: true).
      //
      // Announced before it is thrown: a client calling a tool that does not
      // exist is exactly what an application counting its MCP surface wants
      // to see, and it is the one outcome that never reaches the `catch`
      // below.
      await this.announceToolEnd(name, "refused", context);
      throw new McpToolNotFoundError({ tool: name });
    }

    this.refineRuntimeUnit(
      `tools/${this.safeUnitSegment(tool.name)}`,
      tool.options.rules,
    );

    try {
      // A gate an application holds over every call: a throw refuses it,
      // or `McpToolShortCircuitSignal` returns a normal non-error result.
      await this.alepha.events.emit("mcp:tool:call:begin", {
        name,
        args,
        context,
        annotations: tool.options.annotations,
      });
      const store = tool.isTask ? this.taskStoreFor(context) : undefined;
      if (store) {
        // Answered as a task: checked now, run in the store's worker, which
        // checks again and announces the call's end.
        await tool.checkCall(args, context);
        const state = await store.create({
          tool: name,
          arguments: args,
          clientKey: context!.clientKey!,
          data: context?.data,
          elicitation: this.isPlainObject(
            context?.clientCapabilities?.elicitation,
          )
            ? (context!.clientCapabilities!.elicitation as Record<
                string,
                unknown
              >)
            : undefined,
          ttlMs: tool.taskTtlMs ?? this.taskTtlMs,
        });
        return {
          resultType: "task",
          ...this.taskFields(state),
        } as unknown as McpToolCallResult;
      }
      const result = await tool.execute(args, context);

      // A tool WITHOUT an output schema may return raw MCP content blocks
      // (e.g. an `image` block) instead of JSON — used for binary payloads
      // like attachment previews. Recognized by the CallToolResult shape
      // (`{ content: McpContent[] }`); passed through verbatim. Tools that
      // declare an output schema always go through the structured path
      // below, so a JSON result that happens to carry a `content` array is
      // never mistaken for raw content.
      if (!tool.hasOutputSchema()) {
        const raw = this.asRawToolContent(result);
        if (raw) {
          await this.announceToolEnd(name, "ok", context);
          return raw;
        }
      }

      const callResult: McpToolCallResult = {
        content: [
          {
            type: "text",
            text:
              typeof result === "string"
                ? result
                : JSON.stringify(result ?? null),
          },
        ],
      };

      // Spec 2025-06-18: when the tool declares an outputSchema, the server
      // MUST populate `structuredContent` with the validated result. The
      // text-stringified `content` block remains as a back-compat fallback,
      // and carries the bare value whether or not the envelope wraps it.
      //
      // The tool builds the envelope, because it is the same tool that
      // decides whether the advertised schema wraps: `structuredContent` has
      // to be an object, so a non-object result travels as `{ result }`.
      const structured = tool.toStructuredContent(result);
      if (structured !== undefined) {
        callResult.structuredContent = structured;
      }

      await this.announceToolEnd(name, "ok", context);
      return callResult;
    } catch (error) {
      if (error instanceof McpToolShortCircuitSignal) {
        const shortCircuitResult = error.data.result as McpToolCallResult;
        await this.announceToolEnd(name, "ok", context);
        return shortCircuitResult;
      }
      // An unanswered elicit: the call is not over, so it is not announced
      // either. The provider answers it with an InputRequiredResult, and the
      // retry that finally completes is the one counted.
      if (error instanceof McpInputRequiredSignal) {
        throw error;
      }
      if (this.isCallAborted(error, context)) {
        await this.endAbortedCall(name, context);
        throw error;
      }
      // Not everything that escapes a tool is the model's problem. An McpError
      // carries a JSON-RPC code precisely because it is NOT self-correctable:
      // McpToolOutputError (the tool broke its own output contract),
      // McpUnauthorizedError / McpForbiddenError (the caller may not do this).
      // Flattening those into `isError: true` text discarded the code and told
      // the model to try again at something it can never fix. Rethrowing lets
      // handleMessage map them to real JSON-RPC errors.
      if (error instanceof McpError) {
        if (error instanceof McpToolOutputError) {
          this.log.error(
            `MCP tool "${name}" returned a value violating its own output schema`,
            error,
          );
        }
        // An `McpError` is the caller's problem rather than the server's: a
        // caller who may not, a param the tool cannot read, an output
        // contract the tool broke. The first two are refusals; the third is
        // the tool being wrong, which is the one `error` case here.
        await this.announceToolEnd(
          name,
          error instanceof McpToolOutputError ? "error" : "refused",
          context,
        );
        throw error;
      }

      // Spec 2025-11-25 / SEP-1303: input-validation failures (and other
      // tool-runtime errors) are returned as Tool Execution Errors, not
      // JSON-RPC protocol errors, so the model can self-correct.
      // For Zod validation errors we surface the failing path so the
      // model knows which argument was malformed. Only INPUT decoding can
      // reach here — the output encode throws McpToolOutputError, handled
      // above.
      if (error instanceof SchemaValidationError) {
        const path = error.data.path || "/";
        const message = error.data.message || error.message;
        // A refusal: the model is expected to correct the argument and try
        // again, which is why this is returned rather than thrown.
        await this.announceToolEnd(name, "refused", context);
        return {
          content: [
            {
              type: "text",
              text: `Validation error at ${path}: ${message}`,
            },
          ],
          structuredContent: {
            errors: [{ path, message }],
          },
          isError: true,
        };
      }

      // Log before answering. The result below carries `error.message` and
      // nothing else — no `cause`, no stack — because the framework cannot
      // know who is on the other end of a tool call, and a driver error can
      // carry SQL text, column names and connection details. That is the
      // right payload for the model and a dead end for the operator: a tool
      // that failed once and succeeded on retry left no trail at all to say
      // what broke. The log is operator-only, so it can hold the whole chain
      // at no disclosure cost.
      //
      // A refusal is the exception. A handler that throws with a status below
      // 500 (a 400 for a malformed request, a 404 for a missing row, a 409 for
      // a stale write) is the API working and the agent correcting itself, and
      // logging each one at error buried the real failures in the same stream.
      // Same rule as a page loader and a rejected request: 5xx, and anything
      // with no status at all, stays an error with its whole chain.
      //
      // `warn` rather than `debug`, because debug never leaves a production
      // deployment, and which tool refuses agents most often, and why, is what
      // tells its author the description or the schema misleads. The volume is
      // bounded: a refusal needs a tool call, not a page view. The line keeps
      // the status, the class name and the message, not the stack, which says
      // nothing about an intended refusal.
      const status = (error as { status?: unknown } | undefined)?.status;
      if (typeof status === "number" && status < 500) {
        this.log.warn(`MCP tool "${name}" refused the call`, {
          status,
          error: (error as Error).name,
          message: (error as Error).message,
        });
      } else {
        this.log.error(`MCP tool "${name}" failed`, error as Error);
      }

      // The same split the two log lines above make, so a counter and the log
      // never disagree about what happened.
      await this.announceToolEnd(
        name,
        typeof status === "number" && status < 500 ? "refused" : "error",
        context,
      );

      return {
        content: [
          {
            type: "text",
            text: `Error: ${(error as Error).message}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * A `tools/call` of an `$action({ mcp })`: it runs `action.run()`, under the
   * action's own middlewares, timeout and typed errors, and the ambient
   * signal `handleMessage` set, which the MCP request's cancellation aborts.
   *
   * - A malformed argument is a tool error naming its path, as for a `$tool`.
   * - An `HttpError` (a declared `$error`, a `$secure` refusal, a 400) or a
   *   `TimeoutError` is a tool error, `<name>: <message>`, as
   *   `$ai` reports it to the model. Below 500 it is a refusal, logged at
   *   warn like a `$tool`'s.
   * - The call's own abort is no fault: see {@link isCallAborted}.
   * - Anything else is a fault: logged with its chain, answered as a JSON-RPC
   *   internal error whose message says nothing of it.
   */
  protected async handleActionCall(
    tool: McpActionTool,
    args: Record<string, unknown>,
    context?: McpContext,
  ): Promise<McpToolCallResult> {
    try {
      await this.alepha.events.emit("mcp:tool:call:begin", {
        name: tool.name,
        args,
        context,
        annotations: tool.descriptor.annotations,
      });
      const result = await tool.call(args);
      await this.announceToolEnd(tool.name, "ok", context);
      return {
        content: [
          {
            type: "text",
            text:
              typeof result === "string"
                ? result
                : JSON.stringify(result ?? null),
          },
        ],
      };
    } catch (error) {
      if (error instanceof McpToolShortCircuitSignal) {
        const shortCircuitResult = error.data.result as McpToolCallResult;
        await this.announceToolEnd(tool.name, "ok", context);
        return shortCircuitResult;
      }
      if (this.isCallAborted(error, context)) {
        await this.endAbortedCall(tool.name, context);
        throw error;
      }
      // A malformed argument is the caller's to correct, answered as a
      // `$tool`'s is, with every path. `run()` refuses it as a 400
      // `ValidationError` naming its fields (#Q3201); a raw schema failure is
      // kept for anything that still surfaces one.
      if (error instanceof ValidationError && error.data.issues?.length) {
        const errors = error.data.issues.map((issue) => ({
          path: issue.path || "/",
          message: issue.message,
        }));
        await this.announceToolEnd(tool.name, "refused", context);
        return {
          content: [
            {
              type: "text",
              text: errors
                .map((it) => `Validation error at ${it.path}: ${it.message}`)
                .join("\n"),
            },
          ],
          structuredContent: { errors },
          isError: true,
        };
      }
      if (error instanceof SchemaValidationError) {
        const path = error.data.path || "/";
        const message = error.data.message || error.message;
        await this.announceToolEnd(tool.name, "refused", context);
        return {
          content: [
            { type: "text", text: `Validation error at ${path}: ${message}` },
          ],
          structuredContent: { errors: [{ path, message }] },
          isError: true,
        };
      }
      if (!(error instanceof HttpError || error instanceof TimeoutError)) {
        this.log.error(`MCP tool "${tool.name}" failed`, error as Error);
        await this.announceToolEnd(tool.name, "error", context);
        throw new McpError("Internal error", { cause: error });
      }
      const status = error.status;
      if (status < 500) {
        this.log.warn(`MCP tool "${tool.name}" refused the call`, {
          status,
          error: error.name,
          message: error.message,
        });
      } else {
        this.log.error(`MCP tool "${tool.name}" failed`, error);
      }
      await this.announceToolEnd(
        tool.name,
        status < 500 ? "refused" : "error",
        context,
      );
      return {
        content: [{ type: "text", text: `${error.name}: ${error.message}` }],
        isError: true,
      };
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Tasks (io.modelcontextprotocol/tasks)
  // -----------------------------------------------------------------------------------------------------------------

  /**
   * The store a `tools/call` is answered as a task through, or `undefined`
   * when it is answered plainly: a task needs a bound store, a modern
   * request, a client key to authorize later reads against, and a client
   * that declared the extension.
   */
  protected taskStoreFor(context?: McpContext): McpTaskStore | undefined {
    if (
      !context?.protocolVersion ||
      !context.clientKey ||
      !this.hasExtension(MCP_TASKS_EXTENSION) ||
      !this.clientExtension(context, MCP_TASKS_EXTENSION)
    ) {
      return undefined;
    }
    return this.taskStore();
  }

  /**
   * The task named by `params.taskId`, when it exists and belongs to the
   * caller; `-32602` otherwise, the same answer for a task of another client
   * as for no task at all.
   */
  protected async ownedTask(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<McpTaskState> {
    const taskId = this.requireStringParam(params, "taskId");
    const state = await this.taskStore()?.get(taskId);
    if (
      !state ||
      !context?.clientKey ||
      state.clientKey !== context.clientKey
    ) {
      throw new McpTaskNotFoundError({ taskId });
    }
    return state;
  }

  /**
   * A task's fields on the wire.
   */
  protected taskFields(state: McpTaskState): Record<string, unknown> {
    return {
      taskId: state.id,
      status: state.status,
      createdAt: state.createdAt,
      lastUpdatedAt: state.lastUpdatedAt,
      ttlMs: state.ttlMs,
      pollIntervalMs: this.taskPollIntervalMs,
    };
  }

  /**
   * `tasks/get`: the task, with its result once `completed`, its error once
   * `failed`, and its pending input requests while `input_required`.
   */
  protected async handleTasksGet(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<Record<string, unknown>> {
    const state = await this.ownedTask(params, context);
    return {
      ...this.taskFields(state),
      ...(state.status === "completed" ? { result: state.result } : {}),
      ...(state.status === "failed" && state.error
        ? { error: state.error, statusMessage: state.error.message }
        : {}),
      ...(state.status === "input_required"
        ? { inputRequests: state.inputRequests ?? {} }
        : {}),
    };
  }

  /**
   * `tasks/update`: answer an `input_required` task's requests, which wakes
   * it. A task not waiting for input is refused with `-32602`.
   */
  protected async handleTasksUpdate(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<Record<string, never>> {
    const state = await this.ownedTask(params, context);
    const responses = params.inputResponses;
    if (!this.isPlainObject(responses)) {
      throw new McpInvalidParamsError(
        'Invalid params: missing required object "inputResponses"',
      );
    }
    await this.taskStore()!.answer(state.id, responses);
    return {};
  }

  /**
   * `tasks/cancel`: cooperative. A waiting task is cancelled at once, a
   * running one when its tool honours its signal.
   */
  protected async handleTasksCancel(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<Record<string, never>> {
    const state = await this.ownedTask(params, context);
    await this.taskStore()!.cancel(state.id);
    return {};
  }

  /**
   * Run a task's tool, in the task's worker rather than in a request: what
   * the `$job` behind an `McpTaskStore` calls.
   *
   * The tool runs as the creating call did, from what the task stored:
   * `context.data` and `clientKey` from the task, its `$tool` permission
   * checks against that `data` (published as the current user), no
   * `headers` and no `reportProgress`, `signal` the run's. `context.elicit`
   * is a modern session with the client's declared `elicitation` capability,
   * the answers of every round so far, and the task's id as its digest. An
   * unanswered `elicit` throws `McpInputRequiredSignal` out of here, for the
   * worker to park the task on; the tool is replayed from the top once
   * answered, as an MRTR retry is.
   *
   * Answers what `tools/call` would: a result, an `isError` result, or a
   * thrown `McpError`. A run whose `signal` aborted throws that abort, by
   * which the worker tells a cancelled task from a failed one.
   */
  public async runTask(task: McpTaskRun): Promise<McpToolCallResult> {
    this.materialize();
    const capabilities = task.elicitation
      ? { elicitation: task.elicitation }
      : {};
    const session = new McpElicitationSession(this.alepha, {
      modern: true,
      capabilities,
      answers: task.answers,
      requestDigest: task.taskId,
    });
    // Published as the current user only when it looks like one (an id
    // and roles), as the default `buildContext` stores it: an app that puts
    // something else in `data` gets no user, and its `$secure` refuses.
    if (
      this.isPlainObject(task.data) &&
      typeof task.data.id === "string" &&
      Array.isArray(task.data.roles)
    ) {
      this.alepha.store.set("alepha.security.user" as any, task.data as any);
    }
    return this.handleToolsCall(
      { name: task.tool, arguments: task.arguments },
      {
        clientKey: task.clientKey,
        data: task.data,
        signal: task.signal,
        clientCapabilities: capabilities,
        elicit: session.elicit as never,
      },
    );
  }

  /**
   * Whether `error` is this call's own abort: its signal fired (the client
   * left, or cancelled the request) and the error is that abort, not a
   * failure that happened to follow it.
   *
   * A timeout is never one, nor is an abort that comes from elsewhere (a
   * fetch with its own signal) while the client is still there: both are
   * failures.
   */
  protected isCallAborted(error: unknown, context?: McpContext): boolean {
    const signal = context?.signal ?? this.alepha.context.signal;
    return signal.aborted && this.alepha.context.isAbortError(error, signal);
  }

  /**
   * The end of a call cut short by its client: one debug line, and `aborted`
   * to whoever counts the calls. Never logged as an error: nobody is
   * listening, and a disconnect is not a failure to report.
   */
  protected async endAbortedCall(
    name: string,
    context?: McpContext,
  ): Promise<void> {
    this.log.debug(`MCP tool "${name}" aborted`);
    await this.announceToolEnd(name, "aborted", context);
  }

  /**
   * Say that a `tools/call` finished, and how.
   *
   * Emitted exactly once per call, on every path out of
   * {@link handleToolsCall} including the unregistered-name one. A tool call
   * leaves no trace anywhere else - a write may reach an audit log, a read
   * never does - so this is the only seam an application has for counting
   * what its MCP surface is asked for.
   *
   * ⚠️ **A subscriber must never fail the call it is describing.** A throw
   * here would turn a successful `quest_get` into an error for the agent that
   * asked, so the emit is wrapped: a broken listener costs its own event and
   * nothing else. It is still AWAITED, because a fire-and-forget promise after
   * the response is returned is simply dropped on Cloudflare Workers - so a
   * subscriber must also be quick.
   */
  protected async announceToolEnd(
    name: string,
    outcome: "ok" | "refused" | "error" | "aborted",
    context?: McpContext,
  ): Promise<void> {
    try {
      await this.alepha.events.emit("mcp:tool:call:end", {
        name,
        outcome,
        context,
      });
    } catch (error) {
      this.log.warn(`MCP tool "${name}" end hook failed`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Recognize a tool handler's return value as a pre-built MCP tool result —
   * i.e. it already carries a `content` array of content blocks (text, image,
   * audio, resource, resource_link). Returns the normalized
   * {@link McpToolCallResult} when matched, or `undefined` to fall back to the
   * default JSON/text encoding. Only ever consulted for tools that did NOT
   * declare an output schema (see {@link handleToolsCall}).
   */
  protected asRawToolContent(result: unknown): McpToolCallResult | undefined {
    if (!result || typeof result !== "object") {
      return undefined;
    }
    const candidate = result as {
      content?: unknown;
      isError?: unknown;
      _meta?: unknown;
    };
    if (!Array.isArray(candidate.content) || candidate.content.length === 0) {
      return undefined;
    }
    const allBlocks = candidate.content.every(
      (block): block is McpContent =>
        !!block &&
        typeof block === "object" &&
        typeof (block as { type?: unknown }).type === "string",
    );
    if (!allBlocks) {
      return undefined;
    }
    return {
      content: candidate.content as McpContent[],
      isError:
        typeof candidate.isError === "boolean" ? candidate.isError : undefined,
      _meta:
        candidate._meta && typeof candidate._meta === "object"
          ? (candidate._meta as Record<string, unknown>)
          : undefined,
    };
  }

  protected handleResourcesList(params: Record<string, unknown>): {
    resources: McpResourceDescriptor[];
    nextCursor?: string;
  } {
    const { page, nextCursor } = this.paginateList<
      ResourcePrimitive | McpToolView
    >(
      "resources",
      [...this.resources.values(), ...this.views.values()],
      params,
    );
    return { resources: page.map((r) => r.toDescriptor()), nextCursor };
  }

  protected handleResourceTemplatesList(params: Record<string, unknown>): {
    resourceTemplates: McpResourceTemplateDescriptor[];
    nextCursor?: string;
  } {
    const { page, nextCursor } = this.paginateList(
      "resourceTemplates",
      Array.from(this.resourceTemplates.values()),
      params,
    );
    return {
      resourceTemplates: page.map((t) => t.toDescriptor()),
      nextCursor,
    };
  }

  protected async handleResourcesRead(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<McpResourceReadResult> {
    if (typeof params.uri !== "string" || params.uri.length === 0) {
      this.refineRuntimeUnit("resources/read");
    }
    const uri = this.requireStringParam(params, "uri");

    // A concrete resource always wins over a template that happens to match
    // its URI. Registering `db://users/me` alongside `db://users/{id}` is a
    // deliberate special case, and the special case is the more specific one.
    const resource = this.resources.get(uri) ?? this.views.get(uri);
    if (resource) {
      this.refineRuntimeUnit(
        `resources/${this.safeUnitSegment(resource.name)}`,
      );
      return this.toReadResult(
        uri,
        resource.mimeType,
        await resource.read(context),
        resource.contentMeta,
      );
    }

    let matchedTemplate = false;
    for (const template of this.resourceTemplates.values()) {
      const variables = template.match(uri);
      if (!variables) {
        continue;
      }
      matchedTemplate = true;
      this.refineRuntimeUnit(
        `resources/${this.safeUnitSegment(template.name)}`,
      );
      const content = await template.read(uri, variables, context);
      // A template can match the shape of a URI and still have nothing at it
      // — `folio://3/999` is well-formed and absent. Returning undefined is
      // how a handler says so without inventing empty content.
      if (content === undefined) {
        break;
      }
      return this.toReadResult(uri, template.mimeType, content);
    }

    if (!matchedTemplate) {
      this.refineRuntimeUnit("resources/read");
    }
    throw new McpResourceNotFoundError({ uri });
  }

  /**
   * Shape a handler's {@link ResourceContent} into the wire result.
   */
  protected toReadResult(
    uri: string,
    mimeType: string,
    content: { text?: string; blob?: Uint8Array },
    meta?: Record<string, unknown>,
  ): McpResourceReadResult {
    const resourceContent: McpResourceContent = { uri, mimeType };
    if (meta) {
      resourceContent._meta = meta;
    }

    if (content.text !== undefined) {
      resourceContent.text = content.text;
    }

    if (content.blob !== undefined) {
      // Convert binary to base64 for transport
      resourceContent.blob = Buffer.from(content.blob).toString("base64");
    }

    return { contents: [resourceContent] };
  }

  /**
   * Argument autocompletion for a prompt argument or a resource template's URI
   * variable.
   */
  protected async handleCompletionComplete(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<McpCompletionResult> {
    const ref = params.ref as McpCompletionRef | undefined;
    const argument = params.argument as McpCompletionArgument | undefined;

    if (!argument || typeof argument.name !== "string") {
      throw new McpInvalidParamsError(
        'Invalid params: missing required "argument.name"',
      );
    }

    // Already-filled arguments, so a completion can narrow on them
    // (spec 2025-06-18+). Absent from older clients.
    const filled = (params.context as { arguments?: Record<string, string> })
      ?.arguments;

    const args = {
      argument: { name: argument.name, value: argument.value ?? "" },
      arguments: filled,
      context,
    };

    let candidates: string[];
    if (ref?.type === "ref/prompt") {
      const prompt = this.prompts.get(ref.name);
      if (!prompt) {
        throw new McpPromptNotFoundError({ prompt: ref.name });
      }
      candidates = await prompt.complete(args);
    } else if (ref?.type === "ref/resource") {
      const template = this.resourceTemplates.get(ref.uri);
      if (!template) {
        throw new McpResourceNotFoundError({ uri: ref.uri });
      }
      candidates = await template.complete(args);
    } else {
      throw new McpInvalidParamsError(
        'Invalid params: "ref" must be { type: "ref/prompt", name } or { type: "ref/resource", uri }',
      );
    }

    // A primitive without a `complete` handler answers with an empty list
    // rather than an error: the reference is valid, the server just has
    // nothing to suggest.
    const values = candidates.slice(0, this.completionLimit);
    return {
      completion: {
        values,
        total: candidates.length,
        hasMore: candidates.length > values.length,
      },
    };
  }

  protected handlePromptsList(params: Record<string, unknown>): {
    prompts: McpPromptDescriptor[];
    nextCursor?: string;
  } {
    const { page, nextCursor } = this.paginateList(
      "prompts",
      Array.from(this.prompts.values()),
      params,
    );
    return { prompts: page.map((p) => p.toDescriptor()), nextCursor };
  }

  protected async handlePromptsGet(
    params: Record<string, unknown>,
    context?: McpContext,
  ): Promise<McpPromptGetResult> {
    if (typeof params.name !== "string" || params.name.length === 0) {
      this.refineRuntimeUnit("prompts/get");
    }
    const name = this.requireStringParam(params, "name");
    const args = (params.arguments ?? {}) as Record<string, string>;

    const prompt = this.prompts.get(name);
    if (!prompt) {
      this.refineRuntimeUnit("prompts/get");
      throw new McpPromptNotFoundError({ prompt: name });
    }

    this.refineRuntimeUnit(`prompts/${this.safeUnitSegment(prompt.name)}`);
    const messages = await prompt.get(args, context);

    return {
      description: prompt.description,
      messages: messages.flatMap((msg) =>
        // On the wire a message carries exactly one content block, so a
        // handler that returns several becomes several messages, in order,
        // all with the same role.
        (Array.isArray(msg.content) ? msg.content : [msg.content]).map(
          (block): McpPromptMessage => ({
            role: msg.role,
            content:
              typeof block === "string" ? { type: "text", text: block } : block,
          }),
        ),
      ),
    };
  }
  /**
   * A slug as a display label: `elf` is `Elf`, `my-shop` is `My Shop`.
   */
  protected titleCase(slug: string): string {
    return slug
      .split(/[-_.\s]+/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1))
      .join(" ");
  }
}
