import { McpAppBridge } from "alepha/mcp/view";
import { describe, it } from "vitest";

/**
 * A host window that records what the view posts, and answers on demand.
 */
class FakeHost {
  public readonly posted: any[] = [];
  protected listener?: (event: any) => void;

  public readonly self = {
    addEventListener: (_: "message", listener: (event: any) => void) => {
      this.listener = listener;
    },
    removeEventListener: () => {
      this.listener = undefined;
    },
  };

  public postMessage = (message: unknown): void => {
    this.posted.push(message);
  };

  public send(message: Record<string, unknown>): void {
    this.listener?.({ source: this, data: { jsonrpc: "2.0", ...message } });
  }

  public request(method: string): any {
    return this.posted.find((it) => it.method === method);
  }

  public answer(method: string, answer: Record<string, unknown>): void {
    this.send({ id: this.request(method).id, ...answer });
  }
}

const setup = async () => {
  const host = new FakeHost();
  const bridge = new McpAppBridge(host, host.self);
  const connected = bridge.connect();
  host.answer("ui/initialize", { result: {} });
  await connected;
  return { host, bridge };
};

describe("McpAppBridge", () => {
  it("sends a message as a list of content blocks", async ({ expect }) => {
    const { host, bridge } = await setup();
    const sent = bridge.sendMessage("Hello");
    expect(host.request("ui/message").params).toEqual({
      role: "user",
      content: [{ type: "text", text: "Hello" }],
    });
    host.answer("ui/message", { result: {} });
    expect(await sent).toBe(true);
  });

  it("answers false for a message or a link the host refused", async ({
    expect,
  }) => {
    const { host, bridge } = await setup();
    const sent = bridge.sendMessage("Hello");
    host.answer("ui/message", { result: { isError: true } });
    expect(await sent).toBe(false);

    const opened = bridge.openLink("https://example.app");
    expect(host.request("ui/open-link").params).toEqual({
      url: "https://example.app",
    });
    host.answer("ui/open-link", { result: { isError: true } });
    expect(await opened).toBe(false);
  });

  it("answers true for a link the host opened, and rejects on a protocol error", async ({
    expect,
  }) => {
    const { host, bridge } = await setup();
    const opened = bridge.openLink("https://example.app");
    host.answer("ui/open-link", { result: {} });
    expect(await opened).toBe(true);

    const sent = bridge.sendMessage("Hello");
    host.answer("ui/message", {
      error: { code: -32601, message: "Method not found" },
    });
    await expect(sent).rejects.toThrow("Method not found");
  });

  it("keeps partial input apart from the final input", async ({ expect }) => {
    const { host, bridge } = await setup();
    const input = (method: string, args: Record<string, unknown>) =>
      host.send({
        method: `ui/notifications/${method}`,
        params: { arguments: args },
      });

    input("tool-input-partial", { quarter: "Q" });
    expect(bridge.getState().partialInput).toEqual({ quarter: "Q" });
    expect(bridge.getState().input).toBeUndefined();

    input("tool-input", { quarter: "Q2" });
    expect(bridge.getState().input).toEqual({ quarter: "Q2" });
    expect(bridge.getState().partialInput).toBeUndefined();

    input("tool-input-partial", { quarter: "Q" });
    expect(bridge.getState().input).toEqual({ quarter: "Q2" });
    expect(bridge.getState().partialInput).toBeUndefined();
  });
});
