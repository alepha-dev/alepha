import type { Page } from "@playwright/test";
import WebSocket from "ws";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  createHostInProject,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * Hosts with Ship off (#E166, #Q4058, moved to Settings > Hosts in #Q4935): a
 * project with Plan and Remember only finds Hosts under Settings > Hosts, is
 * offered both kinds, adds a Bay
 * host that connects and reports its stats, reads it offline once it
 * leaves, makes it an Agent host, runs a prompt on it, opens that job, and
 * finds and cancels it on the console's Jobs tab (#Q4524). The offline ALERT waits five minutes of grace, so its proof is
 * `packages/@lore/core/test/host-monitor.spec.ts`, core alone.
 */
const apiCall = async <T>(
  page: Page,
  action: string,
  method: string,
  path: Record<string, string | number>,
  body?: unknown,
): Promise<T> => {
  let url = await apiPath(page, action);
  for (const [key, value] of Object.entries(path)) {
    url = url.replace(`:${key}`, String(value));
  }
  return (await page.evaluate(
    async ({ url, method, body }) => {
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return r.status === 204 ? null : r.json();
    },
    { url, method, body },
  )) as T;
};

/**
 * A fake machine: connect, say hello, push one stats frame, leave.
 */
const reportStats = (baseURL: string, secret: string): Promise<void> =>
  new Promise<void>((done, fail) => {
    const socket = new WebSocket(
      `${baseURL.replace(/^http/, "ws")}/ws/estates`,
      {
        headers: { authorization: `Bearer ${secret}` },
      },
    );
    const timer = setTimeout(
      () => fail(new Error("the fake machine never completed its handshake")),
      20_000,
    );
    socket.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    socket.on("open", () => socket.send(JSON.stringify({ type: "hello" })));
    socket.on("message", (raw) => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString("utf8")
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString("utf8")
          : Buffer.from(raw as ArrayBuffer).toString("utf8");
      if ((JSON.parse(text) as { type?: string }).type !== "welcome") return;
      socket.send(
        JSON.stringify({
          type: "stats",
          cpuPercent: 12,
          memoryPercent: 81,
          at: new Date().toISOString(),
        }),
      );
      // A moment for the frame to land before the close is stamped.
      setTimeout(() => socket.close(), 500);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      done();
    });
  });

/**
 * A fake Agent host that stays: hello, an inventory whose jobs user has
 * Claude Code (what makes an Agent host available since #Q4636, with no
 * check job), and a `running` ack for every command, so a job it is handed
 * stays running until the test closes the socket.
 */
const holdAgentMachine = (baseURL: string, secret: string): WebSocket => {
  const socket = new WebSocket(`${baseURL.replace(/^http/, "ws")}/ws/estates`, {
    headers: { authorization: `Bearer ${secret}` },
  });
  socket.on("open", () => socket.send(JSON.stringify({ type: "hello" })));
  socket.on("message", (raw) => {
    const text = Buffer.isBuffer(raw)
      ? raw.toString("utf8")
      : Array.isArray(raw)
        ? Buffer.concat(raw).toString("utf8")
        : Buffer.from(raw as ArrayBuffer).toString("utf8");
    const frame = JSON.parse(text) as { type?: string; id?: string };
    if (frame.type === "welcome") {
      socket.send(
        JSON.stringify({
          type: "inventory",
          at: new Date().toISOString(),
          host: {},
          apps: [],
          jobs: {
            user: "lore-jobs",
            tools: [
              { name: "claude", kind: "agent", found: true, version: "2.1.0" },
            ],
          },
        }),
      );
      return;
    }
    if (frame.type === "command" && frame.id) {
      socket.send(
        JSON.stringify({ type: "ack", id: frame.id, status: "running" }),
      );
    }
  });
  return socket;
};

test.describe("Hosts with Ship off", () => {
  test("a Plan and Remember project adds, connects, monitors and runs agent jobs on a host", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `hosts-ship-off-${Date.now()}@example.com`,
      "GoodPassw0rd",
    );
    // The wizard's defaults (Plan, Remember): no Ship. Prompts on, which
    // runs the agent jobs (#E175).
    const project = await createProjectViaWizard(page, "Hosts Ship Off", {
      capabilities: ["prompts"],
    });

    // Settings > Hosts: a Bay host is offered, and Cloudflare now points to
    // Accounts rather than being a host kind.
    await page.goto(`/${project.slug}/settings/hosts`);
    await expect(
      page.getByRole("link", { name: "Hosts", exact: true }).first(),
    ).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole("button", { name: "Add a host", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", { name: "Create a new one", exact: true })
      .click();
    await expect(dialog.getByText("Bay", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("radio", { name: "Cloudflare" })).toHaveCount(
      0,
    );
    await expect(dialog.getByTestId("host-create-retired")).toContainText(
      "Cloudflare deploys through an account",
    );
    await page.keyboard.press("Escape");

    const { id: hostId, secret } = await createHostInProject(
      page,
      project.slug,
      "vps-ship-off",
    );

    // It connects and reports, then leaves.
    await reportStats(baseURL ?? "", secret);
    const host = await apiCall<{
      cpuPercent?: number;
      memoryPercent?: number;
      online: boolean;
    }>(page, "getHost", "GET", { hostId });
    expect(host.memoryPercent).toBe(81);
    expect(host.cpuPercent).toBe(12);
    expect(host.online).toBe(false);

    // The console, Ship off: Overview, Commands and Settings, no Processes.
    await page.goto(`/${project.slug}/hosts/vps-ship-off`);
    const tabs = page.getByTestId("bay-tabs");
    await expect(tabs.getByText("Overview")).toBeVisible({ timeout: 15_000 });
    await expect(tabs.getByText("Commands")).toBeVisible();
    await expect(tabs.getByText("Processes")).toHaveCount(0);
    await expect(tabs.getByText("Jobs", { exact: true })).toBeVisible();

    // An Agent host: available once its inventory reports Claude Code
    // found, with no check job since #Q4636. A prompt run on it is the job.
    await apiCall(
      page,
      "updateHost",
      "PATCH",
      { hostId },
      { jobsAllowed: true },
    );
    await apiCall(page, "updateHost", "PATCH", { hostId }, { agentHost: true });
    const machine = holdAgentMachine(baseURL ?? "", secret);
    await expect
      .poll(
        async () =>
          (
            await apiCall<{ hosts: string[] }>(page, "listPromptHosts", "GET", {
              projectId: project.id,
            })
          ).hosts,
        { timeout: 30_000 },
      )
      .toEqual(["vps-ship-off"]);
    const run = await apiCall<{ jobId?: string }>(
      page,
      "runPrompt",
      "POST",
      { projectId: project.id, name: "weekly-status" },
      { host: "vps-ship-off" },
    );
    expect(run.jobId).toBeTruthy();
    const jobs = await apiCall<{ items: Array<{ id: string }> }>(
      page,
      "listProjectJobs",
      "GET",
      { projectId: project.id },
    );
    expect(jobs.items.map((it) => it.id)).toContain(run.jobId);
    // Handed to the machine, which said running; then it leaves.
    await expect
      .poll(
        async () =>
          (
            await apiCall<{ items: Array<{ id: string; status: string }> }>(
              page,
              "listProjectJobs",
              "GET",
              { projectId: project.id },
            )
          ).items.find((it) => it.id === run.jobId)?.status,
        { timeout: 20_000 },
      )
      .toBe("running");
    machine.close();

    // The job page answers, not a 404.
    const response = await page.goto(
      `/${project.slug}/jobs/${jobs.items[0]!.id}`,
    );
    expect(response?.status()).toBe(200);
    await expect(page.getByText("Page not found")).toHaveCount(0);

    // The console's Jobs tab (#Q4524): the machine's jobs, each with its
    // project, a readable one linked to its page. The check was handed to
    // the machine's queue, so it reads running, and the operator stops it
    // from here: the machine is offline, so the job ends when it comes back.
    await page.goto(`/${project.slug}/hosts/vps-ship-off/jobs`);
    const row = page.getByRole("row").filter({
      has: page.getByTestId("host-job-project"),
    });
    await expect(row).toHaveCount(jobs.items.length, { timeout: 15_000 });
    await expect(row.first().getByTestId("host-job-project")).toHaveText(
      "Hosts Ship Off",
    );
    await expect(row.first().getByRole("link")).toHaveAttribute(
      "href",
      `/${project.slug}/jobs/${jobs.items[0]!.id}`,
    );
    await expect(row.first().getByTestId("job-status")).toHaveAttribute(
      "data-status",
      "running",
    );
    const stopped = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/hosts/${hostId}/jobs/${jobs.items[0]!.id}/cancel`),
    );
    await row.first().getByRole("button", { name: "Cancel" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Cancel the job" })
      .click();
    expect((await stopped).status()).toBe(200);
    const commands = await apiCall<{ items: Array<{ kind: string }> }>(
      page,
      "listHostCommands",
      "GET",
      { hostId },
    );
    expect(commands.items.map((it) => it.kind)).toContain("job-cancel");
  });
});
