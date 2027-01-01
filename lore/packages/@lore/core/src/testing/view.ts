/**
 * A host for the specs of a view: what Claude does with one, without Claude.
 *
 * Its own subpath, `@lore/core/testing/view`, apart from `./testing`, which
 * loads server code. It imports the browser side of `alepha/mcp` only.
 *
 * @module
 */
import { McpAppBridge, McpView } from "alepha/mcp/view";

/**
 * Behaves as Claude Desktop was seen to on 2026-12-31: it gives the view a
 * tool's result, mounts it a second time from the result it stored
 * ({@link open} again), and answers `{ "isError": true }` for a link or a
 * message it did not take ({@link refuses}).
 *
 * Every tool the view calls is answered by the function the spec gives; one
 * that throws is Lore refusing, with the error's message as its sentence.
 */
export class FakeViewHost {
  /**
   * The tools the view called, in order, over every time it was opened.
   */
  public readonly calls: FakeViewCall[] = [];

  /**
   * The links the view asked to open.
   */
  public readonly links: string[] = [];

  /**
   * Whether the host turns down links and messages.
   */
  public refuses = false;

  /**
   * Whether the host gets no answer from Lore.
   */
  public down = false;

  protected readonly answer: (
    name: string,
    args: Record<string, unknown>,
  ) => unknown;
  protected readonly stored: FakeViewMessage[] = [];
  protected bridge?: McpAppBridge;
  protected listener?: (event: unknown) => void;

  constructor(
    answer: (name: string, args: Record<string, unknown>) => unknown,
  ) {
    this.answer = answer;
  }

  /**
   * Open the view's bridge, as `McpView.mount` does, and give it again what
   * the host stored. The spec renders the component.
   */
  public async open(): Promise<void> {
    this.bridge?.close();
    const bridge = new McpAppBridge(
      { postMessage: (message) => void this.receive(message as any) },
      {
        addEventListener: (_, listener) => {
          this.listener = listener;
        },
        removeEventListener: () => {
          this.listener = undefined;
        },
      },
    );
    this.bridge = bridge;
    McpView.bridge = bridge;
    await bridge.connect();
    for (const message of this.stored) {
      this.send(message);
    }
  }

  /**
   * The arguments the tool was called with.
   */
  public async input(args: Record<string, unknown>): Promise<void> {
    this.store("ui/notifications/tool-input", { arguments: args });
  }

  /**
   * The tool's result is in.
   */
  public async result(value: unknown): Promise<void> {
    this.store("ui/notifications/tool-result", this.resultOf(value));
  }

  /**
   * Lore refused the tool's call, with this sentence.
   */
  public async refuse(sentence: string): Promise<void> {
    this.store("ui/notifications/tool-result", this.refusalOf(sentence));
  }

  /**
   * The tool's call was cancelled.
   */
  public async cancel(reason: string): Promise<void> {
    this.store("ui/notifications/tool-cancelled", { reason });
  }

  /**
   * The person turned to something else: the document is hidden.
   */
  public static hide(): void {
    FakeViewHost.visibility("hidden");
  }

  /**
   * The document is visible again.
   */
  public static show(): void {
    FakeViewHost.visibility("visible");
  }

  // -------------------------------------------------------------------------------------------------------------------

  protected static visibility(state: DocumentVisibilityState): void {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: state,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }

  protected store(method: string, params: unknown): void {
    const message = { method, params };
    this.stored.push(message);
    this.send(message);
  }

  protected send(message: Record<string, unknown>): void {
    // The bridge takes a message from the window it posts to, and no other.
    const source = (this.bridge as unknown as { host: unknown }).host;
    this.listener?.({ source, data: { jsonrpc: "2.0", ...message } });
  }

  protected async receive(message: {
    id?: number;
    method: string;
    params: any;
  }): Promise<void> {
    if (message.id === undefined) {
      return;
    }
    const reply = await this.reply(message.method, message.params);
    this.send({ id: message.id, ...reply });
  }

  protected async reply(
    method: string,
    params: any,
  ): Promise<Record<string, unknown>> {
    switch (method) {
      case "ui/initialize":
        return { result: { hostContext: { theme: "light" } } };
      case "ui/open-link":
        this.links.push(params.url);
        return { result: this.refuses ? { isError: true } : {} };
      case "ui/message":
        return { result: this.refuses ? { isError: true } : {} };
      case "tools/call":
        return this.call(params.name, params.arguments);
      default:
        return { error: { code: -32601, message: "Method not found" } };
    }
  }

  protected async call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.calls.push({ name, args });
    if (this.down) {
      return { error: { code: -32000, message: "Connection closed" } };
    }
    try {
      return { result: this.resultOf(await this.answer(name, args)) };
    } catch (error) {
      return { result: this.refusalOf((error as Error).message) };
    }
  }

  protected resultOf(value: unknown): Record<string, unknown> {
    const text = JSON.stringify(value);
    return {
      content: [{ type: "text", text }],
      structuredContent: JSON.parse(text),
    };
  }

  protected refusalOf(sentence: string): Record<string, unknown> {
    return { content: [{ type: "text", text: sentence }], isError: true };
  }
}

export interface FakeViewCall {
  name: string;
  args: Record<string, unknown>;
}

interface FakeViewMessage extends Record<string, unknown> {
  method: string;
  params: unknown;
}
