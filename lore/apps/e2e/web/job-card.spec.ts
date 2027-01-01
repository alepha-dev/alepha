import type { FrameLocator, Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  callApi,
  createMachineInProject,
  createProjectViaWizard,
  type PlayedMachine,
  playMachine,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The job card `prompt_run` and `agent_run` draw in an MCP host (#Q6825,
 * #E275), from the built app: read from `/mcp` as a host reads it, put in a
 * sandboxed frame the width Claude gives one, and answered by Lore's own
 * tools while a machine runs the job to its end.
 */

/**
 * What a host loads on each read, in bytes, not compressed.
 */
const WEIGHT_LIMIT = 550_000;

const FRAME_WIDTH = 732;

/**
 * The page of the host, a colour no theme of Lore has.
 */
const HOST_COLOR = "40,90,140";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
}

/**
 * The page of a host: one frame with scripts and nothing else, as the
 * specification asks, and the view's calls answered through `callLore`.
 */
const HOST_PAGE = `<!doctype html><html><body style="margin:0;background:rgb(${HOST_COLOR})">
<iframe id="view" sandbox="allow-scripts" style="border:0;width:${FRAME_WIDTH}px;height:400px"></iframe>
<script>
  const frame = document.getElementById("view");
  const post = (message) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*");
  window.notify = (method, params) => post({ method, params });
  window.opened = new Promise((done) => {
    addEventListener("message", async (event) => {
      if (event.source !== frame.contentWindow) return;
      const { id, method, params } = event.data;
      if (method === "ui/initialize") {
        post({ id, result: { hostContext: { theme: "light" } } });
      } else if (method === "ui/notifications/initialized") {
        done();
      } else if (method === "ui/notifications/size-changed") {
        frame.style.height = params.height + "px";
      } else if (method === "tools/call") {
        post({ id, result: await window.callLore(params.name, params.arguments) });
      }
    });
  });
  window.show = (html) => { frame.srcdoc = html; return window.opened; };
</script></body></html>`;

test.describe("the job card of an MCP host", () => {
  test("is drawn from the built app, follows a job to its end, in light and dark", async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const t = Date.now();
    await registerAndVerify(page, `job-card-${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, "Job Card", {
      capabilities: ["plan", "prompts"],
    });
    const quest = await apiPost<{ shortId: number }>(page, "createQuest", {
      projectId: project.id,
      title: "Fix the cart",
      area: "Main",
      priority: "low",
      objectives: [],
      attachments: [],
    });
    for (const [action, body] of [
      [
        "createAccount",
        {
          name: "team",
          provider: "claude",
          config: { kind: "subscription" },
          secret: "sk-ant-oat01-e2e-job-card-0000",
        },
      ],
      [
        "createPrompt",
        {
          name: "inspect-quest",
          title: "Inspect quest",
          text: "Inspect quest {{quest.reference}}.",
          source: "none",
          args: [{ name: "quest", type: "quest" }],
        },
      ],
    ] as const) {
      const done = await callApi(
        page,
        action,
        "POST",
        { projectId: project.id },
        body,
      );
      expect(done.status, JSON.stringify(done.body)).toBe(200);
    }
    const { token: key } = await apiPost<{ token: string }>(
      page,
      "createApiKey",
      { name: "host" },
    );

    const mcp = async <T>(method: string, params: object): Promise<T> => {
      const response = await fetch(`${baseURL}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const answer = (await response.json()) as {
        result?: T;
        error?: { message: string };
      };
      if (!answer.result) throw new Error(JSON.stringify(answer));
      return answer.result;
    };
    const call = (name: string, args: object) =>
      mcp<ToolResult>("tools/call", { name, arguments: args });
    const readView = async (tool: string) => {
      const { contents } = await mcp<{
        contents: Array<{ mimeType: string; text: string }>;
      }>("resources/read", { uri: `ui://tools/${tool}` });
      return contents[0]!;
    };

    const card = await readView("prompt_run");
    await test.step("both tools draw the same card, under its weight limit", async () => {
      const other = await readView("agent_run");
      expect(card.mimeType).toContain("text/html");
      expect(other.text).toBe(card.text);
      const weight = Buffer.byteLength(card.text);
      expect(weight).toBeGreaterThan(100_000);
      expect(weight, `the card weighs ${weight} bytes`).toBeLessThan(
        WEIGHT_LIMIT,
      );
    });

    // A machine that runs the job until the spec says it is done.
    let release = () => {};
    const released = new Promise<void>((done) => (release = done));
    const { token } = await createMachineInProject(
      page,
      baseURL!,
      project.id,
      "agent-card",
    );
    const machine: PlayedMachine = await playMachine(baseURL!, token, {
      onCommand: async (command, played) => {
        played.send({ type: "ack", id: command.id, status: "running" });
        if (command.kind === "job-run") {
          await released;
          await played.outcome(command.id, {
            status: "done",
            exitCode: 0,
            result:
              "The cart **holds**.\n\n| check | state |\n| --- | --- |\n| build | green |",
          });
        }
        played.send({ type: "ack", id: command.id, status: "done" });
      },
    });

    try {
      const started = await call("prompt_run", {
        project: project.id,
        name: "inspect-quest",
        set: [`quest=${quest.shortId}`],
      });
      expect(started.isError, JSON.stringify(started)).toBeFalsy();

      const host = await context.newPage();
      const asked: string[] = [];
      await host.exposeFunction("callLore", (name: string, args: object) => {
        asked.push(name);
        return call(name, args);
      });
      await host.setContent(HOST_PAGE);
      const view = host.frameLocator("#view");

      await test.step("it follows the job while it runs", async () => {
        await openView(host, card.text, started);
        await expect(
          view.getByRole("heading", {
            name: `inspect-quest on #Q${quest.shortId}`,
          }),
        ).toBeVisible();
        await expect(view.getByText("Fix the cart")).toBeVisible();
        await expect(view.getByText("running", { exact: true })).toBeVisible({
          timeout: 25_000,
        });
        await expect(view.getByText(/agent-card · claude/)).toBeVisible();
        await expect(view.getByRole("button", { name: "Stop" })).toBeVisible();
        await fits(view);
      });

      await test.step("it shows the reply once the job has ended, then calls nothing", async () => {
        release();
        await expect(view.getByText("succeeded")).toBeVisible({
          timeout: 25_000,
        });
        await expect(view.locator("strong")).toHaveText("holds");
        await expect(view.getByRole("table")).toBeVisible();
        await expect(view.getByRole("button", { name: "Stop" })).toHaveCount(0);
        await fits(view);
        expect(new Set(asked)).toEqual(new Set(["job_get"]));
        const reads = asked.length;
        await host.waitForTimeout(11_000);
        expect(asked).toHaveLength(reads);
      });

      await test.step("it follows the host's theme", async () => {
        const light = await cardColor(view);
        await blends(host);
        await test.info().attach("job-card-light", {
          body: await host.locator("#view").screenshot(),
          contentType: "image/png",
        });
        await host.evaluate(() => {
          // A frame is see-through only while its own color scheme is the one
          // of its document: a browser paints it opaque otherwise.
          document.getElementById("view")!.style.colorScheme = "dark";
          (window as unknown as HostWindow).notify(
            "ui/notifications/host-context-changed",
            { theme: "dark" },
          );
        });
        await expect(view.locator("html")).toHaveClass(/dark/);
        await expect.poll(() => cardColor(view)).not.toBe(light);
        await blends(host);
        await test.info().attach("job-card-dark", {
          body: await host.locator("#view").screenshot(),
          contentType: "image/png",
        });
      });
    } finally {
      release();
      await machine.close();
    }
  });
});

interface HostWindow {
  show: (html: string) => Promise<void>;
  notify: (method: string, params: unknown) => void;
}

/**
 * Put the view in the frame, then give it the tool's result.
 */
const openView = (host: Page, html: string, result: ToolResult) =>
  host.evaluate(
    async ({ html, result }) => {
      const self = window as unknown as HostWindow;
      await self.show(html);
      self.notify("ui/notifications/tool-result", result);
    },
    { html, result },
  );

/**
 * Nothing of the card is wider than the frame.
 */
const fits = async (view: FrameLocator) => {
  const width = await view.locator("html").evaluate((html) => html.scrollWidth);
  expect(width).toBeLessThanOrEqual(FRAME_WIDTH);
};

/**
 * The card sits on the host's own page: the corners its radius leaves are the
 * host's colour, and its line shows on all four sides of the frame.
 */
const blends = async (host: Page) => {
  const frame = host.locator("#view");
  const box = (await frame.boundingBox())!;
  const shot = (await frame.screenshot({ scale: "css" })).toString("base64");
  const seen = await host.evaluate(
    async ({ shot, width, height }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${shot}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const at = (x: number, y: number) =>
        [...context.getImageData(x, y, 1, 1).data].slice(0, 3).join(",");
      const [right, bottom] = [width - 1, height - 1];
      const [x, y] = [width >> 1, height >> 1];
      return {
        corners: [at(0, 0), at(right, 0), at(0, bottom), at(right, bottom)],
        sides: [at(x, 0), at(x, bottom), at(0, y), at(right, y)],
        surface: at(4, y),
      };
    },
    { shot, width: Math.floor(box.width), height: Math.floor(box.height) },
  );
  expect(seen.corners).toEqual(Array(4).fill(HOST_COLOR));
  for (const side of seen.sides) {
    expect(side).not.toBe(seen.surface);
  }
};

const cardColor = (view: FrameLocator) =>
  view
    .locator("[data-slot=card]")
    .evaluate((card) => getComputedStyle(card).backgroundColor);
