import type { CDPSession, Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * A two-finger pinch on the questline map (#Q4575, feedback #P2576), at
 * 393x663 with touch: the Safari iOS viewport the report was filed from.
 *
 * The frame is `touch-none`, so the browser's own pinch-zoom is off over the
 * map and the pinch is the pointer handlers' to do. They used to follow one
 * pointer only, so a phone had no zoom at all. Driven on both maps the hook
 * serves: an epic's Flow tab (`Questline`) and a release's (`ReleaseFlow`).
 *
 * The fingers are real touches sent through CDP (`Input.dispatchTouchEvent`),
 * which Chromium turns into the pointer events the hook listens to. An e2e
 * because jsdom has no layout and no touch: the math alone is in
 * `questlineViewport.spec.ts`.
 */

test.use({ viewport: { width: 393, height: 663 }, hasTouch: true });

interface Finger {
  id: number;
  x: number;
  y: number;
}

/**
 * One CDP touch event. A `touchStart` or `touchMove` lists every finger
 * still down, so lifting one of two is a `touchMove` without it; a
 * `touchEnd` lists none and lifts them all.
 */
const touch = async (
  cdp: CDPSession,
  type: "touchStart" | "touchMove" | "touchEnd",
  fingers: Finger[],
) => {
  await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: fingers });
};

/**
 * The map's frame, its centre in page and in frame pixels, and the board's
 * transform, once the last gesture's render has landed.
 */
const readMap = async (page: Page) =>
  page.evaluate(async () => {
    // The last move is a state update: let React commit it before reading.
    for (let i = 0; i < 2; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const frame = document.querySelector<HTMLElement>(
      "[data-testid=questline-viewport]",
    );
    const board = frame?.firstElementChild as HTMLElement | null;
    if (!frame || !board) throw new Error("no questline map on the page");
    const box = frame.getBoundingClientRect();
    const m = new DOMMatrix(getComputedStyle(board).transform);
    return {
      cx: box.left + box.width / 2,
      cy: box.top + box.height / 2,
      // The same centre in the frame's own coordinates, the ones the
      // board's transform is in.
      lx: box.width / 2,
      ly: box.height / 2,
      k: m.a,
      tx: m.e,
      ty: m.f,
    };
  });

/**
 * Two fingers 60px apart about the frame's centre, spread to `spread`px in
 * steps, the way a hand does it.
 */
const pinchOut = async (
  cdp: CDPSession,
  cx: number,
  cy: number,
  spread: number,
) => {
  const at = (half: number): Finger[] => [
    { id: 0, x: cx - half, y: cy },
    { id: 1, x: cx + half, y: cy },
  ];
  await touch(cdp, "touchStart", at(30));
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await touch(cdp, "touchMove", at(30 + ((spread / 2 - 30) * i) / steps));
  }
  return at(spread / 2);
};

test.describe("the questline map on a touch screen", () => {
  test("zooms with a two-finger pinch on an epic's Flow tab and a release's", async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const t = Date.now();
    await registerAndVerify(page, `pinch${t}@example.com`, "GoodPassw0rd");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `PZ${t}`.slice(0, 20),
    );
    await setCapability(page, projectId, "plan", { options: { epics: true } });

    const epic = await page.evaluate(
      async ({ projectId, title }) => {
        const r = await fetch(`/api/createEpic/${projectId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ title }),
        });
        if (!r.ok) throw new Error(`createEpic ${r.status}`);
        return r.json() as Promise<{ id: number; number: number }>;
      },
      { projectId, title: `Pinch${t}` },
    );

    let previous: number | undefined;
    for (const i of [1, 2, 3]) {
      const quest = await apiPost<{ id: number }>(page, "createQuest", {
        projectId,
        title: `P${i}-${t}`,
        description: "Seeded for the pinch",
        area: "lore/quests",
        priority: "medium",
        objectives: [],
        attachments: [],
        ...(previous ? { dependsOn: previous } : {}),
      });
      await page.evaluate(
        async ({ epicId, questId }) => {
          const r = await fetch(`/api/attachQuest/${epicId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ questId }),
          });
          if (!r.ok) throw new Error(`attachQuest ${r.status}`);
        },
        { epicId: epic.id, questId: quest.id },
      );
      previous = quest.id;
    }

    const cdp = await page.context().newCDPSession(page);

    await test.step("the epic's Flow tab", async () => {
      await page.goto(`/${slug}/epics/${epic.number}?tab=flow`);
      await expect(page.getByTestId("questline-zoom-level")).toBeVisible({
        timeout: 20_000,
      });
      await page.waitForLoadState("networkidle");

      // The pointer ids Chromium gives the fingers, for the one lift CDP
      // cannot make (below).
      await page.evaluate(() => {
        const ids: number[] = [];
        (window as unknown as { pinchIds: number[] }).pinchIds = ids;
        document
          .querySelector("[data-testid=questline-viewport]")
          ?.addEventListener("pointerdown", (event) =>
            ids.push((event as PointerEvent).pointerId),
          );
      });
      const before = await readMap(page);
      const fingers = await pinchOut(cdp, before.cx, before.cy, 180);
      const pinched = await readMap(page);

      // 60px apart to 180px: three times the scale, unless the ceiling
      // stopped it first.
      expect(pinched.k).toBeCloseTo(Math.min(2, before.k * 3), 1);
      expect(pinched.k).toBeGreaterThan(before.k * 1.5);

      // The board point under the fingers' midpoint stayed under it.
      const anchor = (m: typeof before) => ({
        x: (m.lx - m.tx) / m.k,
        y: (m.ly - m.ty) / m.k,
      });
      expect(anchor(pinched).x).toBeCloseTo(anchor(before).x, 0);
      expect(anchor(pinched).y).toBeCloseTo(anchor(before).y, 0);

      // Lift one finger: the board stays where it is. CDP lifts every
      // finger or none (a `touchMove` without one leaves it down, standing
      // still), so the second finger's release is dispatched on the frame,
      // as the pointer Chromium knows it by. Its real release, at the
      // `touchEnd` below, then finds nothing left to end.
      await page.evaluate((at) => {
        const frame = document.querySelector(
          "[data-testid=questline-viewport]",
        );
        const ids = (window as unknown as { pinchIds: number[] }).pinchIds;
        frame?.dispatchEvent(
          new PointerEvent("pointerup", {
            pointerId: ids[1],
            pointerType: "touch",
            isPrimary: false,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
          }),
        );
      }, fingers[1]);
      const lifted = await readMap(page);
      expect(lifted).toEqual(pinched);

      // The one left pans from where it is, by what it moves and no more.
      await touch(cdp, "touchMove", [{ ...fingers[0], x: fingers[0].x + 20 }]);
      const panned = await readMap(page);
      expect(panned.k).toBe(pinched.k);
      expect(panned.tx).toBeCloseTo(pinched.tx + 20, 0);
      expect(panned.ty).toBeCloseTo(pinched.ty, 0);
      await touch(cdp, "touchEnd", []);

      await expect(page.getByTestId("questline-zoom-level")).toHaveText(
        `${Math.round(panned.k * 100)}%`,
      );
      // The pinch ended on the map, not on a card's dialog.
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    await test.step("a release's Flow tab, whose cards are links", async () => {
      const release = await page.evaluate(
        async ({ projectId }) => {
          const r = await fetch(`/api/createRelease/${projectId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ tag: "9.9.9" }),
          });
          if (!r.ok) throw new Error(`createRelease ${r.status}`);
          return r.json() as Promise<{ id: number }>;
        },
        { projectId },
      );
      await page.evaluate(
        async ({ epicId, releaseId }) => {
          const r = await fetch(`/api/updateEpic/${epicId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ releaseId }),
          });
          if (!r.ok) throw new Error(`updateEpic ${r.status}`);
        },
        { epicId: epic.id, releaseId: release.id },
      );

      await page.goto(`/${slug}/releases/9.9.9?tab=flow`);
      await expect(page.getByTestId("questline-zoom-level")).toBeVisible({
        timeout: 20_000,
      });
      await page.waitForLoadState("networkidle");
      const url = page.url();

      const before = await readMap(page);
      await pinchOut(cdp, before.cx, before.cy, 120);
      await touch(cdp, "touchEnd", []);
      const after = await readMap(page);

      expect(after.k).toBeGreaterThan(before.k * 1.5);
      // Ending on a card's link opened nothing.
      expect(page.url()).toBe(url);
    });
  });
});
