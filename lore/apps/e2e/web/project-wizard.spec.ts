import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The capability set the server actually stored, by slug.
 *
 * Read rather than inferred from the sidebar: the nav is a separate quest, and
 * a wizard case that asserts through it would go red for the nav's reasons.
 */
const capabilitiesOf = async (
  page: Page,
  slug: string,
): Promise<Array<{ key: string; options: Record<string, boolean> }>> => {
  // ⚠️ Through `apiPath`, not a hand-built URL: `getProjectBySlug` declares
  // an explicit `path`, so the name-derived `/api/<action>/<param>` shape
  // most helpers here use 404s for it.
  const path = await apiPath(page, "getProjectBySlug");
  return page.evaluate(
    async (url) => {
      const r = await fetch(url, { cache: "no-store", credentials: "include" });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const body = (await r.json()) as {
        capabilities: Array<{ key: string; options: Record<string, boolean> }>;
      };
      return body.capabilities;
    },
    path.replace(":slug", slug),
  );
};

/**
 * The creation wizard: pick what the project does, then set it up.
 *
 * Two regressions live here, and the second one only became reachable when the
 * step count stopped being a constant.
 *
 * **The stale draft (Lore #103).** `useForm` builds its `FormModel` once,
 * inside `useMemo(..., [])`, so the submit handler closes over the draft from
 * the first render. Toggling anything re-renders the component while the
 * form's stored handler still sees the initial value. The fix is a ref that is
 * always current; the case below proves a toggle survives submit.
 *
 * **The React 19 button (risk 2 of the spec).** The Next-to-Forge button is a
 * ternary, and React reconciles it by reusing the same `<button>` DOM node and
 * flipping `type` between renders. When advancing to the last step in a click
 * handler, the synchronous flush mutates `type` from "button" to "submit"
 * mid-click, and the browser then dispatches a real `submit` on the form -
 * skipping the final step entirely. `key="next"` / `key="submit"` forces an
 * unmount, so the post-click default action sees the original type. ⚠️ A
 * VARIABLE step count is exactly the condition that fires it, which is why the
 * two-step path is exercised here rather than assumed.
 */
test.describe("Project wizard", () => {
  test("Back on the first step leaves the wizard for Home", async ({
    page,
  }) => {
    const stamp = Date.now();
    await registerAndVerify(
      page,
      `wiz-back-${stamp}@example.com`,
      "GoodPassw0rd",
    );
    await page.goto("/new-project");

    // The first step has no step behind it: Back is a live link, not a
    // disabled button.
    const back = page.getByRole("link", { name: "Back" });
    await expect(back).toBeEnabled({ timeout: 15_000 });
    await back.click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
  });

  test("picks capabilities, sets them up, and the draft survives submit", async ({
    page,
  }) => {
    const stamp = Date.now();
    await registerAndVerify(page, `wiz-${stamp}@example.com`, "GoodPassw0rd");

    await page.goto("/new-project");
    await page.waitForLoadState("networkidle");

    // Step 1 - the name. There is no icon step any more: Settings ▸ Banner
    // already carries the identical upload, so the wizard asked for something
    // it did not need before asking what the project was for.
    await page
      .locator('input[type="text"]')
      .first()
      .fill(`Wiz${stamp}`.slice(0, 24));
    await page.getByRole("button", { name: /^next$/i }).click();

    // Step 2 - what is this project. Work and Knowledge are preselected,
    // Apps and Support are not, which is what they were before this epic.
    const workRow = page.getByRole("button", { name: /^plan\b/i }).first();
    const apps = page.getByRole("button", { name: /^ship\b/i }).first();
    await expect(workRow).toHaveAttribute("aria-pressed", "true");
    await expect(apps).toHaveAttribute("aria-pressed", "false");
    // The four pillars and nothing else (#Q6651): the general capabilities
    // are not asked for.
    const asked = page.locator("button[aria-pressed]");
    await expect(asked).toHaveCount(4);
    await expect(asked).toHaveText([/^Plan/, /^Remember/, /^Build/, /^Ship/]);

    await page.getByRole("button", { name: /^next$/i }).click();

    // Step 3 - set it up. Epics and Releases start OFF: a new project gets a
    // quest list and its board, and adopts the rest later. Turning one on is
    // the draft the submit must carry.
    const epics = page.getByRole("button", { name: /^epics/i }).first();
    // Requirements is turned on in Settings, not here (#Q6651).
    await expect(
      page.getByRole("button", { name: /^requirements/i }),
    ).toHaveCount(0);
    await expect(epics).toHaveAttribute("aria-pressed", "false");
    await epics.click();
    await expect(epics).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: /create project/i }).click();
    await page.waitForURL(
      (url) =>
        url.pathname !== "/new-project" &&
        url.pathname.split("/").filter(Boolean).length === 1,
      { timeout: 15_000 },
    );
    const projectSlug = new URL(page.url()).pathname.split("/").find(Boolean);
    expect(projectSlug).toBeTruthy();

    // ⚠️ Read back from the SERVER rather than looked for in the sidebar. The
    // sidebar reading capabilities is its own quest; what this case is about
    // is whether the draft survived the submit, and the project's own
    // capability set is the direct answer to that. The nav is asserted end to
    // end by the capability e2e specs.
    const created = await capabilitiesOf(page, projectSlug!);

    // Activity, Reports (#Q4007) and Prompts (#Q6651) are on by default,
    // without being asked for; Chat is off.
    expect(created.map((it) => it.key).sort()).toEqual([
      "activity",
      "plan",
      "prompts",
      "remember",
      "reports",
    ]);
    const work = created.find((it) => it.key === "plan");
    // The toggle above.
    expect(work?.options.epics).toBe(true);
    // Left off, and off is what a new project gets.
    expect(work?.options.releases).toBe(false);
    expect(work?.options.requirements).toBe(false);
  });

  test("skips the setup step when nothing has anything to set up", async ({
    page,
  }) => {
    const stamp = Date.now();
    await registerAndVerify(page, `wiz2-${stamp}@example.com`, "GoodPassw0rd");

    await page.goto("/new-project");
    await page.waitForLoadState("networkidle");
    await page
      .locator('input[type="text"]')
      .first()
      .fill(`Kno${stamp}`.slice(0, 24));
    await page.getByRole("button", { name: /^next$/i }).click();

    // Knowledge only: turn Work off. Knowledge's one option is a preference
    // adopted later, so it contributes no wizard section - and with nothing
    // to set up, the wizard is two steps.
    await page.getByRole("button", { name: /^plan\b/i }).click();

    // ⚠️ The button is now the SUBMIT button, on step 2. This is the React 19
    // hazard's exact condition: a variable step count means the ternary flips
    // on a step it did not use to flip on. If the `key` fix ever regresses,
    // the click below fires a submit that skips a step - and the assertion
    // that follows is what catches it, because the project would be created
    // with Work still on.
    await expect(
      page.getByRole("button", { name: /create project/i }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^next$/i })).toHaveCount(0);

    await page.getByRole("button", { name: /create project/i }).click();
    await page.waitForURL(
      (url) =>
        url.pathname !== "/new-project" &&
        url.pathname.split("/").filter(Boolean).length === 1,
      { timeout: 15_000 },
    );

    const projectSlug = new URL(page.url()).pathname.split("/").find(Boolean);
    const created = await capabilitiesOf(page, projectSlug!);

    // Knowledge alone. If the button hazard had fired, the submit would have
    // gone off a step early with the initial draft, and Work would be here.
    // Activity, Reports and Prompts are on by default (#Q6651).
    expect(created.map((it) => it.key).sort()).toEqual([
      "activity",
      "prompts",
      "remember",
      "reports",
    ]);
  });

  test("refuses to advance with nothing picked", async ({ page }) => {
    const stamp = Date.now();
    await registerAndVerify(page, `wiz3-${stamp}@example.com`, "GoodPassw0rd");

    await page.goto("/new-project");
    await page.waitForLoadState("networkidle");
    await page
      .locator('input[type="text"]')
      .first()
      .fill(`Non${stamp}`.slice(0, 24));
    await page.getByRole("button", { name: /^next$/i }).click();

    await page.getByRole("button", { name: /^plan\b/i }).click();
    await page.getByRole("button", { name: /^remember\b/i }).click();

    // At least one is required HERE and nowhere else: a wizard is asking a
    // question and "none" is not an answer to it. The general capabilities
    // the draft carries unseen do not count (#Q6651). Settings has no floor -
    // turning everything off there is a legal state, and the test that the
    // modularity is real.
    await expect(
      page.getByRole("button", { name: /create project|^next$/i }),
    ).toBeDisabled();
  });

  test("a taken name is refused on the first step, before Next", async ({
    page,
  }) => {
    const stamp = Date.now();
    await registerAndVerify(
      page,
      `wiz-taken-${stamp}@example.com`,
      "GoodPassw0rd",
    );
    const taken = `Taken${stamp}`.slice(0, 24);
    await createProjectViaWizard(page, taken);

    await page.goto("/new-project");
    const name = page.locator('input[type="text"]').first();
    const next = page.getByRole("button", { name: /^next$/i });

    // Refused here rather than by the create call three steps later, which
    // answers the same question with a 409.
    await name.fill(taken);
    await expect(page.getByText("That name is already taken.")).toBeVisible({
      timeout: 15_000,
    });
    await expect(next).toBeDisabled();

    // A malformed title says which rule it broke as it is typed, rather than
    // leaving Next greyed out with nothing saying why.
    await name.fill('aleph"');
    await expect(page.getByText(/The character " is not allowed/)).toBeVisible({
      timeout: 15_000,
    });
    await expect(next).toBeDisabled();

    // A name the router owns is refused the same way, for its own reason.
    await name.fill("sigils");
    await expect(
      page.getByText("That name is reserved. Pick another one."),
    ).toBeVisible({ timeout: 15_000 });
    await expect(next).toBeDisabled();

    await name.fill(`Free${stamp}`.slice(0, 24));
    await expect(next).toBeEnabled({ timeout: 15_000 });
  });
});
