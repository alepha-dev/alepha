import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * The three project shapes this epic exists to make possible, end to end.
 *
 * A Lore project used to be a quest tracker with extras: every project had
 * quests whether it wanted them or not, because Quests owned the root and had
 * no flag at all. These are the shapes that were unreachable before, and each
 * case asserts the same three things from a different angle - what the sidebar
 * offers, what a URL typed by hand answers, and what the palette and the
 * create menu will let you start.
 *
 * ⚠️ **Every capability switch is optimistic.** `aria-checked` flips on click
 * and proves nothing about what was stored, and the client batches calls in a
 * ~10ms window, so navigating right after a click cancels a request that has
 * not been sent. The everything-off case therefore arms `waitForResponse`
 * before each click. The two setup-only cases go through `setCapability`,
 * which is a direct awaited PUT and has no such race.
 */

/**
 * The `href`s the project sidebar currently offers, relative to the project.
 *
 * Read as hrefs rather than by label: a label is localized and a heading is
 * ambiguous, while an `href` is what the entry actually is. `/` is the
 * DASHBOARD since #Q2104 and `/activity` is the feed; both are Core and both
 * must survive every case here.
 */
const navHrefs = async (page: Page, slug: string): Promise<string[]> => {
  const links = page.locator(`[data-slot="sidebar"] a[href^="/${slug}"]`);
  // Views commit in a transition (#Q3029): on a project's first open the URL
  // is already there a frame before the sidebar.
  await expect(links.first()).toBeAttached({ timeout: 10_000 });
  const hrefs = await links.evaluateAll((nodes) =>
    nodes.map((node) => (node as HTMLAnchorElement).getAttribute("href")!),
  );
  return [
    ...new Set(
      hrefs
        .map((href) => href.slice(`/${slug}`.length) || "/")
        .filter((href) => !href.startsWith("/settings")),
    ),
  ].sort();
};

const expect404 = async (page: Page, path: string) => {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/page not found/i), path).toBeVisible({
    timeout: 10_000,
  });
};

const openPalette = async (page: Page, query: string) => {
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.getByPlaceholder(/search/i).last();
  await expect(input).toBeVisible({ timeout: 10_000 });
  await input.fill(query);
  // The search is debounced and batched; give the list a beat to settle
  // rather than asserting on the first paint, which is always empty.
  await page.waitForTimeout(1_200);
};

const openCreateMenu = async (page: Page) => {
  await page.getByTestId("project-create-menu").click();
  await expect(page.getByRole("menu")).toBeVisible({ timeout: 10_000 });
};

test.describe("Project capabilities", () => {
  test("a Remember-only project has folios and nothing else", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const ts = Date.now();
    await registerAndVerify(page, `kno${ts}@example.com`, "GoodPassw0rd");

    // Through the wizard with Work unchecked. `project-wizard.spec.ts` owns
    // the wizard's own behaviour (including that this path is two steps, not
    // three); what is asserted here is the project it produces.
    await page.goto("/new-project");
    await page.waitForLoadState("networkidle");
    await page
      .locator('input[type="text"]')
      .first()
      .fill(`Kno${ts}`.slice(0, 20));
    await page.getByRole("button", { name: /^next$/i }).click();
    await page.getByRole("button", { name: /^plan\b/i }).click();
    await page.getByRole("button", { name: /create project/i }).click();
    await page.waitForURL(
      (url) =>
        url.pathname !== "/new-project" &&
        url.pathname.split("/").filter(Boolean).length === 1,
      { timeout: 15_000 },
    );
    const slug = new URL(page.url()).pathname.split("/").find(Boolean)!;

    // The dashboard is Core; Reports (#Q4007) and Prompts, whose entry is the
    // sidebar's Bots mode (#Q6651), are switches on by default; Folios is
    // Remember's. Nothing else: Activity is Core too, and opens from the
    // dashboard (#Q6830).
    // ⚠️ No `/inbox`: the page is Core too, but its rail entry was removed in
    // favour of the header bell (feedback #P2127).
    expect(await navHrefs(page, slug)).toEqual([
      "/",
      "/folios",
      "/reports",
      "/sessions/new",
    ]);

    // A URL typed by hand is a page that does not exist, not a 403 and not a
    // redirect: the project genuinely has no such surface.
    await expect404(page, `/${slug}/quests`);
    await expect404(page, `/${slug}/apps`);
    await expect404(page, `/${slug}/feedback`);

    await page.goto(`/${slug}/`);
    await page.waitForLoadState("networkidle");

    await openPalette(page, "a");
    // The palette would otherwise be the one surface left offering a way into
    // Work, from a keystroke, past every route guard above.
    await expect(page.getByText(/^quests$/i)).toHaveCount(0);
    await page.keyboard.press("Escape");

    await openCreateMenu(page);
    await expect(
      page.getByRole("menuitem", { name: /new folio/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /new quest/i }),
    ).toHaveCount(0);
  });

  test("a Ship-only project watches apps and drops the feedback they send", async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);

    const ts = Date.now();
    await registerAndVerify(page, `app${ts}@example.com`, "GoodPassw0rd");
    const { id, slug } = await createProjectViaWizard(
      page,
      `App${ts}`.slice(0, 20),
      { capabilities: ["ship"], options: { ship: ["track"] } },
    );
    // The wizard's own defaults are Work and Knowledge; this project is Apps
    // alone, so both come back off.
    await setCapability(page, id, "plan", { enabled: false });
    await setCapability(page, id, "remember", { enabled: false });
    await page.reload();
    await page.waitForLoadState("networkidle");

    // No Artifacts: they are builds pushed to deploy, and this project's
    // Ship has `track` without `deploy` (#Q3631). No Workflows either: the
    // page is out of the sidebar for now (#Q4566).
    expect(await navHrefs(page, slug)).toEqual([
      "/",
      "/apps",
      "/reports",
      "/sessions/new",
    ]);
    // Feedback is off, so the feedback inbox is not a page this project has.
    await expect404(page, `/${slug}/feedback`);

    // Enrol one deployed copy, then mint its sigil from the Settings tab the
    // way an operator does - it is the only place the cleartext token exists.
    // A fresh sigil carries all four kinds, `feedback` included, which is
    // exactly the app this case is about: one reporting something the project
    // does not collect.
    const created = await page.evaluate(
      async ({ projectId }) => {
        const r = await fetch(`/api/projects/${projectId}/apps`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ app: "acme", env: "production" }),
        });
        return r.ok;
      },
      { projectId: id },
    );
    expect(created).toBe(true);

    await page.goto(`/${slug}/apps/acme/production/settings`);
    await page.waitForLoadState("networkidle");
    await page
      .getByRole("button", { name: "Create a sigil", exact: true })
      .click();
    const panel = page
      .getByRole("alert")
      .filter({ hasText: /Copy this token/i });
    await expect(panel).toBeVisible({ timeout: 15_000 });
    const token = (await panel.locator("code").first().innerText()).trim();
    expect(token).toMatch(/^sg_/);

    // ⚠️ Through Playwright's isolated `request` fixture, never the page: the
    // page's `fetch` is patched to attach the session bearer, which would
    // replace the sigil token and prove nothing about the ingest credential.
    const baseURL = new URL(page.url()).origin;
    const ingest = await request.post(`${baseURL}/sigils/ingest`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        environment: "production",
        host: "acme.example.com",
        events: [
          { kind: "feedback", title: "dropped", description: "on the floor" },
        ],
      },
    });
    // ⚠️ **Accepted, and discarded.** The reporting client fails open on any
    // config error, so refusing the batch would make an enrolled app retry
    // forever. `gatesFor` needs `ship.track` AND `plan.feedback` for this kind,
    // and Feedback is off - so the batch is 2xx and nothing is written.
    expect(ingest.ok()).toBe(true);

    const feedbackCount = await page.evaluate(
      async ({ projectId }) => {
        const r = await fetch(
          `/api/projects/${projectId}/feedback?status=pending`,
          { credentials: "include" },
        );
        if (!r.ok) return -1;
        const body = (await r.json()) as { items: unknown[] };
        return body.items.length;
      },
      { projectId: id },
    );
    expect(feedbackCount).toBe(0);

    // And the app's Settings tab says so, which is the whole point: from both
    // ends the app looks healthy, because `absorb` stamps `lastSeenAt` for a
    // batch every gate rejected.
    await page.goto(`/${slug}/apps/acme/production/settings`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/feedback is not collected/i)).toBeVisible({
      timeout: 15_000,
    });

    // Reports is Core and its tabs declare their own capability: Overview has
    // none, and Delivery is Ship's.
    await page.goto(`/${slug}/reports`);
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByTestId("reports-tabs").getByRole("link", { name: "Delivery" }),
    ).toBeVisible({
      timeout: 15_000,
    });
    // Flow belongs to Plan, which is off.
    await expect(page.locator(`a[href="/${slug}/reports/flow"]`)).toHaveCount(
      0,
    );
    // Quality is Reports' option since #Q4217, off by default: a Ship-only
    // project shows no Quality tab, not even its empty state.
    await expect(
      page.locator(`a[href="/${slug}/reports/quality"]`),
    ).toHaveCount(0);

    // ⚠️ But a quality PUSH is accepted whatever the switches say: pushed by
    // CI under a CI credential, it must never turn a build red because
    // somebody turned Quality off.
    const pushed = await page.evaluate(
      async ({ projectId }) => {
        const r = await fetch(`/api/projects/${projectId}/quality/runs`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            commitSha: "abcdef1234567",
            branch: "main",
            coverage: {
              lines: 91.2,
              statements: 90.4,
              functions: 88,
              branches: 79.5,
            },
            tests: { total: 120, passed: 119, failed: 0, skipped: 1 },
            durationMs: 42_000,
          }),
        });
        return r.ok;
      },
      { projectId: id },
    );
    expect(pushed).toBe(true);

    // Turning Quality on brings the tab back with what CI pushed.
    await setCapability(page, id, "reports", {
      enabled: true,
      options: { quality: true },
    });
    await page.goto(`/${slug}/reports/quality`);
    await expect(page).toHaveURL(/\/reports\/quality/);
    await expect(page.getByText("Coverage on main")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("everything off leaves a project that still works, and gives it all back", async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const ts = Date.now();
    await registerAndVerify(page, `off${ts}@example.com`, "GoodPassw0rd");
    const { id, slug } = await createProjectViaWizard(
      page,
      `Off${ts}`.slice(0, 20),
      { capabilities: ["ship"], options: { plan: ["feedback"] } },
    );

    // Something in each capability, so "hides, never deletes" has something
    // to hide. The quest is what the last assertion reads back.
    await page.evaluate(
      async ({ projectId }) => {
        const r = await fetch("/api/createQuest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            projectId,
            title: "Survives being hidden",
            description: "",
            area: "general",
            priority: "medium",
          }),
        });
        if (!r.ok) throw new Error(await r.text());
      },
      { projectId: id },
    );

    // ⚠️ Off from SETTINGS, through the real switches - this case is about
    // the page a person uses, and `setCapability` would skip the optimistic
    // control the epic's e2e traps are about. Each click is armed first: the
    // switch flips instantly and proves nothing. Every master is on General >
    // Capabilities since #Q2565, one page for all three.
    const masters = {
      plan: "Plan",
      remember: "Remember",
      ship: "Ship",
    };
    await page.goto(`/${slug}/settings/capabilities`);
    await page.waitForLoadState("networkidle");
    for (const [key, label] of Object.entries(masters)) {
      const master = page.getByRole("switch", { name: label, exact: true });
      await expect(master).toHaveAttribute("aria-checked", "true", {
        timeout: 10_000,
      });
      const saved = page.waitForResponse((res) =>
        res.url().includes(`/capabilities/${key}`),
      );
      await master.click();
      expect((await saved).ok(), key).toBe(true);
    }

    await page.goto(`/${slug}/`);
    await page.waitForLoadState("networkidle");

    // The dashboard, Reports and Prompts' Bots mode (their switches
    // were left on, #Q4007, #Q6651), and that is the whole rail. A legal
    // state by the epic's decision 8, and the test that the modularity is
    // real.
    //
    // ⚠️ Notifications is Core too - the events that fill it span Work (quest
    // mentions, releases) and Support (feedback mentions), so it could never
    // hang off either - and it is nonetheless absent HERE, because its rail
    // entry was removed in favour of the header bell (feedback #P2127). The
    // page still exists and the bell still reaches it with every capability
    // off; `inbox.spec.ts` is where that is asserted.
    expect(await navHrefs(page, slug)).toEqual([
      "/",
      "/reports",
      "/sessions/new",
    ]);

    // The feed still renders what happened while the capabilities were on:
    // the rows are filtered by kind, never purged.
    await expect(page.getByText(/activity/i).first()).toBeVisible({
      timeout: 15_000,
    });

    await openCreateMenu(page);
    // Invite belongs to no capability, so the owner keeps it - and it is the
    // only thing left.
    await expect(
      page.getByRole("menuitem", { name: /invite member/i }),
    ).toBeVisible();
    await expect(page.getByRole("menuitem")).toHaveCount(1);
    await page.keyboard.press("Escape");

    await openPalette(page, "survives");
    await expect(page.getByText(/^quests$/i)).toHaveCount(0);
    await expect(page.getByText(/^folios$/i)).toHaveCount(0);
    await page.keyboard.press("Escape");

    for (const path of ["quests", "folios", "apps", "feedback"]) {
      await expect404(page, `/${slug}/${path}`);
    }

    // ⚠️ Settings still reaches the switches that turn them back on, and it
    // has to: a page you cannot reach is a capability you cannot turn back
    // on. They are all on General > Capabilities, which is always listed.
    // Members is Core and stays too; each capability's own section goes with
    // it (#Q2565).
    await page.goto(`/${slug}/settings`);
    await page.waitForLoadState("networkidle");
    // Machines is a Core settings section (#E166, #Q4935): a machine works with
    // every capability off.
    for (const always of ["capabilities", "members", "machines"]) {
      await expect(
        page.locator(`a[href="/${slug}/settings/${always}"]`).first(),
        always,
      ).toBeVisible({ timeout: 10_000 });
    }
    for (const gone of ["work", "knowledge", "apps", "areas"]) {
      await expect(
        page.locator(`a[href="/${slug}/settings/${gone}"]`),
        gone,
      ).toHaveCount(0);
    }

    // And back. Nothing was deleted, so the quest is exactly where it was -
    // "hides, never deletes", proven from the outside.
    await page.goto(`/${slug}/settings/capabilities`);
    await page.waitForLoadState("networkidle");
    const back = page.waitForResponse((res) =>
      res.url().includes("/capabilities/plan"),
    );
    await page.getByRole("switch", { name: "Plan", exact: true }).click();
    expect((await back).ok()).toBe(true);

    await page.goto(`/${slug}/quests`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Survives being hidden")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("Feedback is an option of Plan: on from Settings, off hides the inbox and keeps what it holds", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const t = Date.now();
    await registerAndVerify(page, `fb${t}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(page, `Fb${t}`.slice(0, 20));
    const title = `Fold${t}`;

    // Support was a capability of its own until #E143; Feedback is a switch
    // under Plan's master now, beside Epics and Releases.
    const toggle = async (on: boolean) => {
      await page.goto(`/${slug}/settings/capabilities`);
      await page.waitForLoadState("networkidle");
      const option = page.getByRole("switch", {
        name: "Feedback",
        exact: true,
      });
      await expect(option).toHaveAttribute("aria-checked", String(!on), {
        timeout: 10_000,
      });
      const saved = page.waitForResponse((res) =>
        res.url().includes("/capabilities/plan"),
      );
      await option.click();
      expect((await saved).ok()).toBe(true);
    };

    // Off by default: the wizard offers it, never preselects it.
    expect(await navHrefs(page, slug)).not.toContain("/feedback");
    await toggle(true);

    await page.goto(`/${slug}/request?type=bug`);
    await page.waitForLoadState("networkidle");
    await page.locator("textarea").first().fill(`${title}\nIt broke.`);
    await page.getByRole("button", { name: /^submit feedback$/i }).click();
    await page.waitForURL(new RegExp(`/${slug}/feedback$`), {
      timeout: 15_000,
    });
    await expect(page.getByText(title).first()).toBeVisible({
      timeout: 10_000,
    });
    expect(await navHrefs(page, slug)).toContain("/feedback");

    // Off: the inbox leaves the sidebar and its page is gone.
    await toggle(false);
    await page.goto(`/${slug}/`);
    await page.waitForLoadState("networkidle");
    expect(await navHrefs(page, slug)).not.toContain("/feedback");
    await expect404(page, `/${slug}/feedback`);

    // And back: an option that is off hides, it never deletes.
    await toggle(true);
    await page.goto(`/${slug}/feedback`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(title).first()).toBeVisible({
      timeout: 15_000,
    });
  });
});
