import { createE2ePortAllocator } from "alepha/testing/playwright";

/**
 * One slot per Playwright config in this repository, which is what makes an
 * intra-checkout collision impossible rather than unlikely.
 *
 * This is the half of e2e port allocation that is ours rather than the
 * framework's: the mechanism (band, stride, checkout-hash derivation, bind
 * probe, per-worker walk) lives in `alepha/testing/playwright` and knows
 * nothing about which suites exist, while the names below are this
 * repository's business and must never ship to a consumer.
 *
 * An explicit registry cannot drift: a new suite either appears here or does
 * not typecheck. The previous scheme derived the slot from the app's dev port
 * (`default % 100`) and so depended on two unrelated numbers staying
 * coordinated by comment.
 *
 * Ten slots filled a stride of 10, so the band's `stride` is 20 here, which
 * leaves room up to slot 19. Raising it moved every suite's derived port once.
 *
 * ⚠️ Numbers are not reshuffled when a suite goes away. Slot 2 was
 * `apps/examples/playground`, retired once `apps/ui` replaced it; slots 1, 7
 * and 8 were Lore's suite and the Bay end-to-end, which left with Lore and Bay
 * for their own repositories (#E72); Lore's suites came back on 11 to 13 when
 * it dropped its own copy of this file (#Q5145). Slots 0, 3, 7, 8 and 10 were
 * suites `alepha e2e` runs now, on ports of its own (#Q6515). Renumbering the
 * survivors would move every other suite's derived port for no gain.
 */
export const E2E_SLOTS = {
  "actor-runtime": 1,
  mobile: 2,
  ssr: 4,
  "ssr-dev": 5,
  ui: 6,
  "mobile-api": 9,
  // Lore's e2e (lore/apps/e2e), which boots one instance per worker.
  lore: 11,
  // A Lore instance with no mail, booted for the sign-in page it shows
  // (lore/apps/e2e/web/login-no-mail.spec.ts).
  "lore-no-mail": 12,
  // A Lore instance booted for one test, whose first page request must be
  // the test's own (lore/apps/e2e/web/feedback.spec.ts).
  "lore-fresh": 13,
} as const;

export type E2eApp = keyof typeof E2E_SLOTS;

/**
 * The e2e port for one suite, shared by every Playwright config in the repo.
 *
 * Same reasoning as `vitest.projects.ts`: a setting that must hold across five
 * configs lives in one place, and a caller contributes nothing but its own
 * name.
 *
 * **An e2e port is never a dev port.** Until this was rewritten the two were
 * literally the same number: `apps/docs` served dev on 3302 and ran e2e on
 * 3302, lore on 3303 and 3303, and so on down the band. With
 * `reuseExistingServer` on, `yarn dev` in one terminal and `yarn e2e` in
 * another meant Playwright quietly adopted the DEV server and ran the whole
 * suite against it: hot-reloaded sources instead of `node dist`, the dev
 * database instead of `:memory:`, and a green report either way. The bands are
 * now disjoint, so that particular lie is unreachable:
 *
 * | band          | who owns it                                              |
 * |---------------|----------------------------------------------------------|
 * | 3300-3399     | dev servers (`dev.port` in each `alepha.config.ts`)       |
 * | 5173+         | dev servers with no `dev.port` (Vite default, multi-app)  |
 * | 11883/15432/16379/19090 | `compose.yml` test services                     |
 * | **4300-4999** | **the suites with a Playwright config, and nothing else** |
 * | 7200-7899     | `alepha e2e`                                             |
 *
 * Nothing else in the repo may allocate inside the e2e band. The answer is
 * memoised per app (`E2E_PORT_<APP>`), so a suite calling this from both its config
 * and its setup gets the same port twice, and `E2E_PORT` set by hand
 * overrides the whole thing.
 *
 * @param app the suite's key in {@link E2E_SLOTS}.
 */
export const e2ePort = createE2ePortAllocator(E2E_SLOTS, { stride: 20 });

export const E2E_BAND_START = e2ePort.band.start;
export const E2E_BAND_END = e2ePort.band.end;

/**
 * Every port a suite would accept for a given checkout, best first.
 *
 * Re-exported bound to {@link E2E_SLOTS} so this repository's own test can
 * assert the arithmetic against this repository's dev-port bands.
 */
export const candidatePorts = (root: string, app: E2eApp): number[] =>
  e2ePort.candidates(root, app);

/**
 * A port for ONE Playwright worker of a suite that boots a server per worker.
 *
 * Lore's e2e does: each worker boots its own instance on its own in-memory
 * database, which is what lets its specs run `fullyParallel` (see
 * `lore/apps/e2e/web/_fixtures.ts`). Never memoised; see
 * `E2ePortAllocator.worker`.
 */
export const e2eWorkerPort = (app: E2eApp, workerIndex: number): number =>
  e2ePort.worker(app, workerIndex);
