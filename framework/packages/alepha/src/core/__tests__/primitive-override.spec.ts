import { $hook, Alepha, AlephaError } from "alepha";
import { describe, it } from "vitest";

type HookEvent = "test:echoed" | "configure" | "ready";

describe("Primitive.override", () => {
  it("should shallow-merge partial options", ({ expect }) => {
    class App {
      hook = $hook({
        on: "test:echoed" as HookEvent,
        handler: () => {},
      });
    }
    const alepha = Alepha.create().with(App);
    const app = alepha.inject(App);

    app.hook.override({ on: "configure" });

    expect(app.hook.options.on).toBe("configure");
    // handler preserved (not touched by override)
    expect(typeof app.hook.options.handler).toBe("function");
  });

  it("should be chainable and return this", ({ expect }) => {
    class App {
      hook = $hook({
        on: "test:echoed" as HookEvent,
        handler: () => {},
      });
    }
    const alepha = Alepha.create().with(App);
    const app = alepha.inject(App);

    const result = app.hook
      .override({ on: "configure" })
      .override({ on: "ready" });

    expect(result).toBe(app.hook);
    expect(app.hook.options.on).toBe("ready");
  });

  it("should throw AlephaError after alepha has started", async ({
    expect,
  }) => {
    class App {
      hook = $hook({
        on: "test:echoed" as HookEvent,
        handler: () => {},
      });
    }
    const alepha = Alepha.create().with(App);
    await alepha.start();
    const app = alepha.inject(App);

    expect(() => app.hook.override({ on: "configure" })).toThrow(AlephaError);
    expect(() => app.hook.override({ on: "configure" })).toThrow(
      /Cannot override primitive/,
    );
  });

  it("should support subclass override via constructor", ({ expect }) => {
    class AppRouter {
      hook = $hook({
        on: "test:echoed" as HookEvent,
        handler: () => {},
      });
    }
    class MyAppRouter extends AppRouter {
      constructor() {
        super();
        this.hook.override({ on: "configure" });
      }
    }

    const alepha = Alepha.create().with(MyAppRouter);
    const app = alepha.inject(MyAppRouter);

    expect(app.hook.options.on).toBe("configure");
  });

  // A hook subscribes as soon as its class is created (#Q6268).
  it("moves a hook to another event from a subclass constructor, not after registration", async ({
    expect,
  }) => {
    class App {
      ran: string[] = [];
      hook = $hook({
        on: "test:echoed" as HookEvent,
        handler: () => {
          this.ran.push("original");
        },
      });
    }
    class MyApp extends App {
      constructor() {
        super();
        this.hook.override({
          on: "ready",
          handler: () => {
            this.ran.push("mine");
          },
        });
      }
    }

    const late = Alepha.create().with(App);
    late.inject(App).hook.override({ on: "ready" });
    await late.start();
    expect(late.inject(App).ran).toEqual([]);
    await late.events.emit("test:echoed", undefined);
    expect(late.inject(App).ran).toEqual(["original"]);
    await late.stop();

    const early = Alepha.create().with({ provide: App, use: MyApp }).with(App);
    await early.start();
    expect(early.inject(App).ran).toEqual(["mine"]);
    await early.stop();
  });
});

declare module "alepha" {
  interface Hooks {
    "test:echoed": unknown;
  }
}
