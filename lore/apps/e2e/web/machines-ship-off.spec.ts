import { expect, test } from "./_fixtures.ts";
import {
  callApi,
  createMachineInProject,
  createProjectViaWizard,
  playMachine,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * Machines with Ship off (#E166, #Q4058): a project with Plan and Remember
 * only finds them under Settings > Machines, its machine connects and reports
 * its gauges, reads offline once it leaves, runs a prompt's job with no check
 * first, and stops that job when the job page asks. The offline ALERT waits
 * five minutes of grace, so its proof is a server spec, core alone.
 */
test.describe("Machines with Ship off", () => {
  test("a Plan and Remember project monitors a machine and runs agent jobs on it", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `machines-ship-off-${Date.now()}@example.com`,
      "GoodPassw0rd",
    );
    // The wizard's defaults (Plan, Remember): no Ship. Prompts on, which
    // runs the agent jobs (#E175).
    const project = await createProjectViaWizard(page, "Machines Ship Off", {
      capabilities: ["prompts"],
    });

    await page.goto(`/${project.slug}/settings/machines`);
    await expect(
      page.getByRole("link", { name: "Machines", exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: "Add a machine" }),
    ).toBeEnabled();
    const { token } = await createMachineInProject(
      page,
      baseURL!,
      project.id,
      "vps-ship-off",
    );

    // It connects and reports, then leaves.
    const read = async () =>
      (
        await callApi(page, "getMachine", "GET", {
          projectId: project.id,
          machine: "vps-ship-off",
        })
      ).body as {
        online: boolean;
        stats: Array<{ gauges: Record<string, number> }>;
      };
    const reporting = await playMachine(baseURL!, token, {
      gauges: { "cpu.percent": 12, "memory.percent": 81 },
    });
    await expect
      .poll(async () => (await read()).stats.at(-1)?.gauges, {
        timeout: 20_000,
      })
      .toEqual({ "cpu.percent": 12, "memory.percent": 81 });
    expect((await read()).online).toBe(true);
    await reporting.close();
    await expect
      .poll(async () => (await read()).online, { timeout: 20_000 })
      .toBe(false);

    await page.goto(`/${project.slug}/machines/vps-ship-off`);
    await expect(page.getByTestId("machine-overview")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    await expect(page.getByText("12%", { exact: true })).toBeVisible();
    await expect(page.getByText("81%", { exact: true })).toBeVisible();

    // A machine whose jobs user has Claude Code is available with no check
    // job (#Q4636). A prompt run on it is the job.
    const agent = await playMachine(baseURL!, token, {
      onCommand: async (command, machine) => {
        if (command.kind === "job-run") {
          machine.send({ type: "ack", id: command.id, status: "running" });
          return;
        }
        if (command.kind !== "job-cancel") return;
        const jobCommandId = command.payload.jobCommandId as string;
        machine.send({ type: "ack", id: command.id, status: "done" });
        await machine.outcome(jobCommandId, { status: "cancelled" });
        machine.send({
          type: "ack",
          id: jobCommandId,
          status: "failed",
          step: "cancelled",
        });
      },
    });
    try {
      await expect
        .poll(
          async () =>
            (
              await callApi(page, "listPromptHosts", "GET", {
                projectId: project.id,
              })
            ).body.hosts,
          { timeout: 30_000 },
        )
        .toEqual(["vps-ship-off"]);
      const run = await callApi(
        page,
        "runPrompt",
        "POST",
        { projectId: project.id, name: "weekly-status" },
        { host: "vps-ship-off" },
      );
      expect(run.status).toBe(200);
      const jobId = run.body.jobId as string;
      expect(jobId).toBeTruthy();
      const status = async () =>
        (
          (
            await callApi(page, "listProjectJobs", "GET", {
              projectId: project.id,
            })
          ).body.items as Array<{ id: string; status: string }>
        ).find((it) => it.id === jobId)?.status;
      // Handed to the machine, which said running.
      await expect.poll(status, { timeout: 20_000 }).toBe("running");

      // The job page answers, not a 404.
      const response = await page.goto(`/${project.slug}/jobs/${jobId}`);
      expect(response?.status()).toBe(200);
      await expect(page.getByText("Page not found")).toHaveCount(0);

      // Stopped from the job page: the machine is told, and the job ends.
      await page.getByTestId("job-more").click();
      await page.getByTestId("job-cancel").click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Cancel the job" })
        .click();
      await expect.poll(status, { timeout: 20_000 }).toBe("cancelled");

      // The console's Commands tab says what was asked of the machine.
      await page.goto(`/${project.slug}/machines/vps-ship-off/commands`);
      for (const kind of ["job-run", "job-cancel"]) {
        await expect(
          page.getByRole("cell", { name: kind, exact: true }),
        ).toBeVisible({ timeout: 15_000 });
      }
    } finally {
      await agent.close();
    }
  });
});
