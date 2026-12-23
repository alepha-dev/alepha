import * as fs from "node:fs";
import * as path from "node:path";

import { type Browser, expect, type Page } from "@playwright/test";
import WebSocket from "ws";

/**
 * Where the running instance writes mail.
 *
 * A getter rather than a constant because each Playwright worker now boots its
 * own Lore on its own `DATA_DIR` (see `_fixtures.ts`). A shared constant would
 * have every worker reading every other worker's verification codes, which is
 * the one thing that makes per-worker isolation pointless.
 *
 * Falls back to the framework's default `DATA_DIR` so a run without the
 * fixture, or a helper used outside one, behaves as it always did.
 */
export const emailDirOf = (): string =>
  process.env.LORE_E2E_DATA_DIR
    ? path.join(process.env.LORE_E2E_DATA_DIR, "emails")
    : path.join(process.cwd(), "node_modules/.alepha/emails");

/**
 * Poll the dev-mail directory for the most recent message addressed to `email`.
 * The local email provider writes one JSON file per email; we sort by mtime so
 * concurrent tests don't get tripped by earlier-but-renamed siblings.
 *
 * Pass `match` when `email` may already have another message on disk within the
 * 1 s mtime slack (for example, a registration/sign-in code sent just before an
 * invitation), so polling keeps waiting for the expected mail.
 */
export const findLatestEmail = async (
  email: string,
  maxWaitMs = 5_000,
  since?: number,
  match?: (raw: string) => boolean,
): Promise<string | null> => {
  const start = Date.now();
  const sanitized = email.replace(/[^a-zA-Z0-9@.-]/g, "_");
  // 1s of slack: file mtimes are coarser than `Date.now()` on some
  // filesystems, so an email written moments after `since` can carry a
  // timestamp a hair before it.
  const floor = since === undefined ? 0 : since - 1_000;
  while (Date.now() - start < maxWaitMs) {
    const dir = emailDirOf();
    if (fs.existsSync(dir)) {
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith(sanitized) && f.endsWith(".eml.json"))
        .map((f) => ({
          path: path.join(dir, f),
          mtime: fs.statSync(path.join(dir, f)).mtime.getTime(),
        }))
        .filter((f) => f.mtime >= floor)
        .sort((a, b) => b.mtime - a.mtime);
      for (const file of files) {
        const raw = readWhole(file.path);
        // A mail still being written reads as truncated JSON: wait for it
        // rather than falling back to an older file.
        if (raw === null) break;
        if (!match || match(raw)) return file.path;
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
};

/**
 * Read a mail file once it holds its whole JSON, or `null` while still being
 * written.
 */
const readWhole = (file: string): string | null => {
  try {
    const raw = fs.readFileSync(file, "utf-8");
    JSON.parse(raw);
    return raw;
  } catch {
    return null;
  }
};

/**
 * Pull the 6-character verification code out of the HTML body of a dev email.
 * Matches either the styled `letter-spacing` span or any 6-char span.
 */
export const extractCode = (json: string): string | null => {
  const body = JSON.parse(json)?.body;
  if (typeof body !== "string") return null;
  const m =
    body.match(/letter-spacing:\s*8px[^>]*>[\s\n]*([A-Z0-9]{6})[\s\n]*</i) ??
    body.match(/<span[^>]*>[\s\n]*([A-Z0-9]{6})[\s\n]*<\/span>/i);
  return m ? m[1] : null;
};

/**
 * Pull the invite link out of the HTML body of a dev invitation email.
 *
 * Returns the PATH, not the absolute URL: `PUBLIC_URL` is unset under
 * `yarn start`, so the mail builds a root-relative address and the spec has
 * to navigate against `baseURL` anyway.
 */
export const extractInviteUrl = (json: string): string | null => {
  const body = JSON.parse(json)?.body;
  if (typeof body !== "string") return null;
  const m = body.match(/href="([^"]*\/auth\/register\?invitation=[^"]+)"/i);
  return m ? m[1].replace(/&amp;/g, "&") : null;
};

/**
 * Resolve an Alepha API endpoint by inspecting the SSR-injected `apiLinks`
 * map embedded in the HTML. Avoids hard-coding paths the framework derives
 * from action names.
 *
 * ⚠️ `__ssr_private`, not `__ssr`: since alepha 185bd574a the links are
 * per-visitor state, kept out of the page a shared cache may serve.
 */
export const apiPath = async (page: Page, action: string): Promise<string> => {
  const result = await page.evaluate(() => {
    const node = document.getElementById("__ssr_private");
    if (!node?.textContent) return null;
    try {
      const parsed = JSON.parse(node.textContent) as {
        "alepha.server.request.apiLinks"?: {
          prefix?: string;
          actions?: Record<string, { path: string }>;
        };
      };
      return parsed["alepha.server.request.apiLinks"] ?? null;
    } catch {
      return null;
    }
  });
  if (!result?.actions?.[action]) {
    throw new Error(`API action '${action}' not found in apiLinks`);
  }
  return `${result.prefix ?? "/api"}${result.actions[action].path}`;
};

export const apiPost = async <T>(
  page: Page,
  action: string,
  body: unknown,
): Promise<T> => {
  const url = await apiPath(page, action);
  return (await page.evaluate(
    async ({ url, body }) => {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        throw new Error(`${r.status} ${await r.text()}`);
      }
      return r.json();
    },
    { url, body },
  )) as T;
};

/**
 * Turn a project feature toggle on (or off) from within an e2e flow.
 *
 * Replaces the old `unlockShopFeature`, which had to farm gold from a
 * throwaway quest and POST a purchase. The gold Shop is gone — the
 * per-quest modules (`questReminder`, `questChrono`) are
 * plain owner-controlled switches now, so the e2e just flips the flag.
 */
export type CapabilityKey =
  | "plan"
  | "remember"
  | "build"
  | "ship"
  | "chat"
  | "prompts"
  | "reports";

/**
 * Turn one of a project's capabilities on or off, and set its options.
 *
 * ⚠️ **Options are sent WHOLE and replace what was stored**, which is why this
 * reads the project back first: a spec turning one option on must not clear
 * the others by omitting them. The rule is the write path's, and the same one
 * `kanbanColumnConfig` and `tagColors` already follow - omitting a key is how
 * it is cleared, and a server-side merge cannot express that.
 *
 * Replaced `setProjectFeature`, which posted `{ features: { key: value } }` to
 * `updateProjectById`. That body no longer exists, and the 19 call sites were
 * rewritten rather than shimmed: a shim would have kept the old vocabulary
 * alive in the specs long after the thing it named was gone.
 */
export const setCapability = async (
  page: Page,
  projectId: number,
  key: CapabilityKey,
  over: { enabled?: boolean; options?: Record<string, boolean> } = {},
): Promise<void> => {
  const enabled = over.enabled ?? true;
  const url = `/api/projects/${projectId}/capabilities/${key}`;
  await page.evaluate(
    async ({ url, enabled, options, projectId, key }) => {
      let existing: Record<string, boolean> = {};
      if (enabled) {
        const read = await fetch(`/api/getProjectById/${projectId}`, {
          credentials: "include",
        });
        if (read.ok) {
          const project = (await read.json()) as {
            capabilities: Array<{
              key: string;
              options: Record<string, boolean>;
            }>;
          };
          existing =
            project.capabilities.find((it) => it.key === key)?.options ?? {};
        }
      }
      const r = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          enabled,
          options: { ...existing, ...options },
        }),
      });
      if (!r.ok) throw new Error(`setCapability ${r.status} ${await r.text()}`);
    },
    { url, enabled, options: over.options, projectId, key },
  );
};

/**
 * Opens a project's board: `/quests`, then its Board tab. The board is a
 * view of the Quests page, not a route of its own, so there is no URL to
 * go to directly.
 */
export const openBoard = async (page: Page, projectSlug: string) => {
  await page.goto(`/${projectSlug}/quests`);
  await page
    .getByTestId("quests-view-tabs")
    .getByRole("tab", { name: "Board" })
    .click();
  await expect(page.getByTestId("kanban-board")).toBeVisible({
    timeout: 15_000,
  });
};

/**
 * Picks an option in a `Control` select found by its trigger's test id, and
 * waits out the `pointer-events: none` Base UI leaves on `<body>` when the
 * listbox closes, so the next click is not swallowed.
 */
export const pickSelectOption = async (
  page: Page,
  testId: string,
  option: string,
) => {
  await page.getByTestId(testId).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(page.getByTestId(testId)).toContainText(option);
  await page.waitForFunction(
    () => document.body.style.pointerEvents !== "none",
  );
};

/**
 * Add one sub-column to a project's Kanban band.
 *
 * A direct URL rather than `apiPost`, for the same reason
 * `setCapability` uses one: `apiPath` resolves an action to its declared
 * path, `:id` and all, and has nowhere to put the parameter.
 */
export const addKanbanColumn = async (
  page: Page,
  projectId: number,
  name: string,
): Promise<void> => {
  const url = `/api/addKanbanColumn/${projectId}`;
  await page.evaluate(
    async ({ url, name }) => {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name }),
      });
      if (!r.ok)
        throw new Error(`addKanbanColumn ${r.status} ${await r.text()}`);
    },
    { url, name },
  );
};

/**
 * Register a fresh user and land on "/" signed in as them.
 *
 * ⚠️ **This does NOT drive the registration UI, on purpose.** It posts the
 * same two-phase registration the form posts, reads the verification code from
 * the dev-mail directory exactly as the UI path does, then mints a session
 * through `/_auth/token`. The token route sets cookies, and `page.request`
 * shares the browser context's cookie jar, so the browser is authenticated
 * when this returns.
 *
 * **Why:** 172 of this suite's 174 tests called the UI flow, and it costs
 * ~2.5s each - a page load, a Turnstile widget lifecycle, a `toPass` hydration
 * loop, a 300ms-granularity poll for a deferred email, and two more
 * navigations. Measured head to head on 2026-09-09: UI 2639/2525/2426ms
 * against 203/238/289ms here, ~10.5x. That was ~73% of the entire
 * `e2e-lore` CI job, spent re-proving the registration form on every test of
 * something else.
 *
 * The registration UI is still tested, and by the two specs whose subject it
 * actually is: `register.spec.ts` drives the form three times (including the
 * captcha container and the OTP step) and `invitation.spec.ts` drives it for
 * the invited guest. Both write the flow out inline and always did, so this
 * change removed no UI coverage - it removed 132 rehearsals of it. The UI-
 * driving `registerAndVerifyViaUi` was deleted with them rather than left as
 * a helper with no callers.
 *
 * Post-condition is deliberately identical to the UI flow's - signed in, on
 * "/" - so the two are interchangeable at every call site.
 */
export const registerAndVerify = async (
  page: Page,
  email: string,
  password: string,
) => {
  const sentAfter = Date.now();

  // `captchaToken` is accepted rather than skipped: the realm has
  // `captchaRequired` on, and the e2e server runs Cloudflare's documented
  // "always passes" test secret (`1x0000...AA`), which answers `success: true`
  // for ANY token. Verified against siteverify directly, not assumed.
  const intentRes = await page.request.post("/api/users/register", {
    data: { email, password, captchaToken: "e2e" },
  });
  if (!intentRes.ok()) {
    throw new Error(
      `register intent ${intentRes.status()}: ${await intentRes.text()}`,
    );
  }
  const intent = (await intentRes.json()) as { intentId: string };

  const emailPath = await findLatestEmail(email, 20_000, sentAfter);
  expect(emailPath, `verification email for ${email}`).not.toBeNull();
  const code = extractCode(fs.readFileSync(emailPath!, "utf-8"));
  expect(code).not.toBeNull();
  expect(code).toHaveLength(6);

  const completeRes = await page.request.post("/api/users/register/complete", {
    data: { intentId: intent.intentId, emailCode: code, captchaToken: "e2e" },
  });
  if (!completeRes.ok()) {
    throw new Error(
      `register complete ${completeRes.status()}: ${await completeRes.text()}`,
    );
  }

  const signedInAfter = Date.now();
  const tokenRes = await page.request.post(
    "/_auth/token?provider=credentials",
    {
      data: { username: email, password },
    },
  );
  if (tokenRes.status() === 401) {
    // A password on a browser the account has not used is confirmed by a
    // code (`deviceTrust`, on wherever Lore sends mail, #Q4854): read it off
    // disk and clear the step as the page would, which also writes the
    // device into the context's cookie jar.
    const body = (await tokenRes.json()) as {
      name?: string;
      data?: { challenge?: string; deviceTrust?: boolean };
    };
    if (!body.data?.deviceTrust || !body.data.challenge) {
      throw new Error(`sign-in 401: ${JSON.stringify(body)}`);
    }
    const confirmCode = await newDeviceCodeFor(email, signedInAfter);
    const mfaRes = await page.request.post("/_auth/mfa", {
      data: { challenge: body.data.challenge, code: confirmCode },
    });
    if (!mfaRes.ok()) {
      throw new Error(`new device ${mfaRes.status()}: ${await mfaRes.text()}`);
    }
  } else if (!tokenRes.ok()) {
    throw new Error(`sign-in ${tokenRes.status()}: ${await tokenRes.text()}`);
  }

  await page.goto("/");
};

/**
 * The code of the newest second-factor mail to `email` ("Your sign-in
 * code"). A confirmation within the code's cooldown mails nothing and takes
 * the code already sent, so a mail older than `since` is taken too, once no
 * newer one has come for a few seconds.
 */
const newDeviceCodeFor = async (
  email: string,
  since: number,
): Promise<string> => {
  const sanitized = email.replace(/[^a-zA-Z0-9@.-]/g, "_");
  const latest = () => {
    const dir = emailDirOf();
    if (!fs.existsSync(dir)) return undefined;
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(sanitized) && f.endsWith(".eml.json"))
      .map((f) => path.join(dir, f))
      .map((file) => ({ file, mtime: fs.statSync(file).mtime.getTime() }))
      .sort((a, b) => b.mtime - a.mtime)
      .find(({ file }) => {
        try {
          return /your sign-in code/i.test(
            JSON.parse(fs.readFileSync(file, "utf-8")).subject ?? "",
          );
        } catch {
          return false;
        }
      });
  };
  const deadline = Date.now() + 20_000;
  const settle = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const found = latest();
    if (found && (found.mtime >= since - 1_000 || Date.now() > settle)) {
      const code = extractCode(fs.readFileSync(found.file, "utf-8"));
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No new-device code was mailed to ${email}`);
};

/**
 * Fill and submit the sign-in form. Resolves `true` when it lands on the
 * home page, `false` when it does not - a wrong password, or an account that
 * does not exist yet.
 */
export const signIn = async (
  page: Page,
  email: string,
  password: string,
  timeout = 15_000,
): Promise<boolean> => {
  await page.goto("/auth/login");
  await submitSignInForm(page, email, password);
  try {
    await page.waitForURL(/^http:\/\/[^/]+\/$/, { timeout });
    return true;
  } catch {
    return false;
  }
};

/**
 * Wait until React has taken over a server-rendered page.
 *
 * ⚠️ Before the first click on a form, always. A form submitted before that is
 * posted by the browser itself (`method="post"`, which keeps a password out of
 * the URL), to a page that answers a POST with a bare "Not Found": no retry
 * finds a field on it again (#Q5998).
 */
export const waitForHydration = async (page: Page): Promise<void> => {
  await page.waitForSelector("html[data-alepha-hydrated='true']");
};

/**
 * Fill and submit the sign-in form already on screen, and leave the waiting
 * to the caller: where a sign-in lands is the thing a redirect-carrying spec
 * is asserting, so it cannot be baked in here the way `signIn` bakes in "/".
 */
export const submitSignInForm = async (
  page: Page,
  email: string,
  password: string,
): Promise<void> => {
  await waitForHydration(page);

  const identifier = page
    .getByRole("textbox", { name: /identifier|email/i })
    .first();
  const secret = page.getByRole("textbox", { name: /password/i }).first();

  // The page is email first (#E199): the address, Continue, then the step
  // the account has, the password for every account this suite makes. Under
  // `toPass` because a value typed as React takes over is discarded.
  //
  // ⚠️ Every action in there has a timeout of its own. A slow Continue may
  // answer while the next try fills or clicks what it just replaced, and an
  // action with no timeout then waits for it until `toPass` gives up, on a
  // page that shows the password field all along (#Q5998).
  await expect(async () => {
    if (!(await secret.isVisible())) {
      await identifier.fill(email, { timeout: 2_000 });
      await expect(identifier).toHaveValue(email, { timeout: 2_000 });
      await page
        .getByRole("button", { name: /^continue$/i })
        .click({ timeout: 2_000 });
    }
    // Continue waits for the captcha's token, which Turnstile may take a
    // few seconds to hand over on a loaded machine.
    await expect(secret).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });

  await expect(async () => {
    await secret.fill(password, { timeout: 2_000 });
    await expect(secret).toHaveValue(password);
  }).toPass({ timeout: 15_000 });

  // Scoped to the form: the header carries its own "Sign In" button, and an
  // unscoped match is a strict-mode violation on any render showing both.
  const sentAfter = Date.now();
  await page
    .locator("form")
    .getByRole("button", { name: /sign in/i })
    .first()
    .click();

  // A right password on a browser the account has not used confirms it by
  // a code (`deviceTrust`, on wherever Lore sends mail, #Q4854), and every
  // spec's browser is a new one. Clear the step when it shows; a wrong
  // password leaves the form, and the caller's wait reports that.
  const shown = await Promise.race([
    page
      .getByText("Confirm it's you")
      .waitFor({ state: "visible", timeout: 10_000 })
      .then(
        () => true,
        () => false,
      ),
    page
      .waitForURL((url) => !url.pathname.startsWith("/auth/login"), {
        timeout: 10_000,
      })
      .then(
        () => false,
        () => false,
      ),
  ]);
  if (!shown) {
    return;
  }
  const code = await newDeviceCodeFor(email, sentAfter);
  await page.locator("input[data-input-otp]").fill(code);
};

/**
 * The realm admin, shared by every spec that needs one.
 *
 * It **cannot be made per-spec**: `playwright.config.ts` passes exactly one
 * `ADMIN_EMAIL` to the server, and `AppSecurityProvider` turns that single
 * address into `adminEmails`, so it is the only account the realm ever
 * promotes. `playwright.config.ts` reads these same constants, so the address
 * the server promotes and the address the specs sign in as cannot drift.
 */
export const ADMIN_EMAIL = "admin@example.com";
export const ADMIN_PASSWORD = "GoodPassw0rd";

/**
 * Sign in as the realm admin.
 *
 * The account is registered once per worker by `_fixtures.ts`, before any
 * spec runs, so this only ever signs in - and a failure here is a real
 * failure rather than "some other spec had not created it yet".
 *
 * Registering it per-spec is what reddened CI the moment
 * `admin-user-detail.spec.ts` was un-skipped and stopped being the only admin
 * spec: it and `admin-analytics.spec.ts` both called `registerAndVerify` with
 * the shared address against one server and one in-memory database, so
 * whichever ran second died on "Email verification code has already been
 * used" - in setup, on line 45, which reads like a broken fixture rather than
 * a collision with a file it never mentions.
 *
 * Registering it lazily instead ("sign in, and register if that fails") was
 * tried and rejected: it makes a slow or mis-hydrated login indistinguishable
 * from a missing account, so a false negative silently becomes a duplicate
 * registration and the same error comes back.
 */
export const signInAsAdmin = async (page: Page): Promise<void> => {
  expect(await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD), "admin sign-in").toBe(
    true,
  );
};

/**
 * Drive the 3-step project-create wizard: name → logo (skip) → modules →
 * submit. Keeps the module defaults (folios + kanban + releases on,
 * feedback off). Returns the new project id parsed from the URL.
 */
export interface WizardSetup {
  /**
   * Capabilities to end up with, on top of the wizard's own defaults.
   *
   * ⚠️ **Applied AFTER the wizard, through `setCapability`.** A spec that
   * needs Apps is not testing the wizard's Apps checkbox - `project-wizard`
   * is - and driving four checkboxes and a second step from 29 call sites
   * would make every one of them a wizard test that happens to be about
   * something else.
   */
  capabilities?: CapabilityKey[];
  /**
   * Per-capability options to turn on, e.g. `{ plan: ["epics"] }`.
   */
  options?: Partial<Record<CapabilityKey, string[]>>;
}

/**
 * Create a project the way a person does, then set up whatever the spec needs.
 *
 * ⚠️ **The wizard's own defaults are what a project gets here**, deliberately.
 * This helper used to promise "folios + kanban + releases on", which meant no
 * spec outside `project-wizard` ever exercised the real defaults - and made
 * every one of them silently depend on three switches it never mentioned. A
 * spec that needs the board or releases says so now, which is also the
 * documentation.
 */
export const createProjectViaWizard = async (
  page: Page,
  title: string,
  setup: WizardSetup = {},
): Promise<{ id: number; organizationId: string; slug: string }> => {
  await page.goto("/new-project");
  await page.waitForLoadState("networkidle");
  await page.locator('input[type="text"]').first().fill(title);
  // Step 1 (name) → Step 2 (what is this project). The icon step is gone:
  // Settings ▸ Banner carries the identical upload.
  await page.getByRole("button", { name: /^next$/i }).click();
  // Step 2 → Step 3 (set it up). Work and Knowledge are preselected, and Work
  // has options, so there is always a third step from these defaults.
  await page.getByRole("button", { name: /^next$/i }).click();
  // Step 3 → submit
  await page.getByRole("button", { name: /create project/i }).click();

  // The wizard lands on `/<slug>` — a single root segment. Matched with a
  // predicate rather than a regex because `/new-project`, the page we are
  // leaving, is also a single root segment and would satisfy one immediately.
  await page.waitForURL(
    (url) =>
      url.pathname !== "/new-project" &&
      url.pathname.split("/").filter(Boolean).length === 1,
    { timeout: 15_000 },
  );

  const slug = new URL(page.url()).pathname.split("/").find(Boolean);
  expect(slug).toBeTruthy();

  // Both identities, because callers need both: every URL takes the slug,
  // while `setCapability`, `apiPost` and the rest of the HTTP API still
  // take the integer id.
  const path = await apiPath(page, "getProjectBySlug");
  const project = await page.evaluate(
    async (url) => {
      const r = await fetch(url, { credentials: "include" });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return r.json() as Promise<{ id: number; organizationId: string }>;
    },
    path.replace(":slug", slug!),
  );

  for (const key of setup.capabilities ?? []) {
    await setCapability(page, project.id, key, {
      options: Object.fromEntries(
        (setup.options?.[key] ?? []).map((option) => [option, true]),
      ),
    });
  }
  for (const [key, options] of Object.entries(setup.options ?? {})) {
    if ((setup.capabilities ?? []).includes(key as CapabilityKey)) continue;
    await setCapability(page, project.id, key as CapabilityKey, {
      options: Object.fromEntries(options.map((option) => [option, true])),
    });
  }

  // ⚠️ Reloaded once, and only when there was setup to apply. The wizard has
  // already landed on `/<slug>` and seeded `currentProjectAtom` from the
  // project as CREATED, so every write above is invisible to the page the
  // caller is holding - the sidebar would still be the one the wizard made.
  // Without this the first assertion in a spec reads a stale nav and the
  // failure looks like the capability write not working.
  if (setup.capabilities?.length || Object.keys(setup.options ?? {}).length) {
    await page.reload();
    await page.waitForLoadState("networkidle");
  }

  return {
    id: project.id,
    organizationId: project.organizationId,
    slug: slug!,
  };
};

/**
 * Open a fresh `BrowserContext` (isolated cookie jar) and register a new
 * user in it. Returns the context, its page, and the generated email.
 *
 * Tests that need two authenticated users at once (e.g. invitation flow:
 * inviter + invitee) call this once for the second user — the default
 * `page` fixture handles the first.
 *
 * The caller is responsible for `await ctx.close()` once finished.
 */
export const newUserContext = async (
  browser: Browser,
  baseURL: string,
  label: string,
): Promise<{
  ctx: Awaited<ReturnType<Browser["newContext"]>>;
  page: Page;
  email: string;
}> => {
  const ctx = await browser.newContext({ baseURL });
  const page = await ctx.newPage();
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}@example.com`;
  await registerAndVerify(page, email, "GoodPassw0rd");
  return { ctx, page, email };
};

/**
 * Type into the shared markdown editor.
 *
 * Two things changed when MDXEditor became a View/Edit toggle, and both
 * matter here:
 *
 * 1. **The editor is not mounted until Edit mode** on the quest surfaces, so
 *    this switches first, by the `data-testid` toggle they carry. A folio's
 *    is always mounted.
 * 2. **`.fill()` still does not work.** CodeMirror's surface is a
 *    contenteditable like Lexical's was, so the text has to be typed. The
 *    select-all + Delete replaces `fill()`'s clearing behaviour.
 *
 * `nth` picks among several editors on screen (0-based).
 */
export async function fillMarkdownEditor(
  page: import("@playwright/test").Page,
  text: string,
  nth = 0,
): Promise<void> {
  const toggle = page.getByTestId("markdown-mode-toggle").nth(nth);
  if (await toggle.count()) {
    if ((await toggle.getAttribute("data-mode")) === "view") {
      await toggle.click();
    }
  } else {
    // A folio is edited where it is read, so its editor is there already.
    const alreadyEditing = await page.locator(".lore-md-edit").count();
    if (!alreadyEditing) await page.keyboard.press("ControlOrMeta+e");
  }

  const editor = page.locator(".lore-md-edit .cm-content").nth(nth);
  await editor.waitFor({ state: "visible", timeout: 10_000 });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await editor.pressSequentially(text);
}

/**
 * Base UI leaves `pointer-events: none` on `<body>` after a dialog or a
 * listbox closes, and the next click then lands on nothing until React
 * happens to re-render. The popup is genuinely gone by then; this only clears
 * the residue it left.
 */
export const releasePointerEvents = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    document.body.style.pointerEvents = "";
  });
};

/**
 * Answer the confirmation `useDialog()` opened, by the label on its action
 * button, and wait for it to close.
 *
 * The dialog is found by that button, not as the last dialog on the page: a
 * confirmation that opens another dialog (Rotate opens the token reveal)
 * would otherwise be "still visible" forever, as the next one. The account
 * dialog is never it: a confirmation stacks over it, and the account dialog
 * holds buttons of every name, so it would match too and never hide.
 */
export const confirmDialog = async (
  page: Page,
  label: string,
): Promise<void> => {
  const dialog = page
    .locator(
      '[role="alertdialog"], [role="dialog"]:not([data-slot="settings-dialog"])',
    )
    .filter({ has: page.getByRole("button", { name: label, exact: true }) })
    .last();
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole("button", { name: label, exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await releasePointerEvents(page);
};

/**
 * Add permissions to a rank the project already holds, keeping its name and
 * the rest of its set, through the ranks API as the signed-in owner.
 *
 * A default rank is seeded from the capabilities the project had when it was
 * created, so a spec that turns a capability on afterwards widens the rank
 * the way an owner would in the matrix.
 */
export const grantRank = async (
  page: Page,
  organizationId: string,
  key: string,
  extra: string[],
): Promise<void> => {
  const list = (await apiPath(page, "getOrganizationRanks")).replace(
    ":organizationId",
    organizationId,
  );
  const ranks = (await (await page.request.get(list)).json()) as {
    items: Array<{ key: string; name: string; permissions: string[] }>;
  };
  const rank = ranks.items.find((it) => it.key === key);
  expect(rank, `no rank keyed ${key}`).toBeTruthy();
  await saveRank(page, organizationId, key, rank!.name, [
    ...new Set([...rank!.permissions, ...extra]),
  ]);
};

/**
 * Write a rank with exactly these permissions, through the ranks API as the
 * signed-in owner, under a stable key a spec can assign.
 *
 * For a rank no base offers: a project starts with owner, admin, member and
 * viewer, and "Create rank" copies one of them.
 */
export const saveRank = async (
  page: Page,
  organizationId: string,
  key: string,
  name: string,
  permissions: string[],
): Promise<void> => {
  const path = (await apiPath(page, "saveOrganizationRank"))
    .replace(":organizationId", organizationId)
    .replace(":key", key);
  const response = await page.request.put(path, {
    data: { name, permissions },
  });
  expect(response.ok(), await response.text()).toBe(true);
};

/**
 * Call one `$action` by name over the page's session, answering its status
 * and body rather than throwing: a spec asserts refusals as much as
 * successes.
 */
export const callApi = async (
  page: Page,
  action: string,
  method: string,
  params: Record<string, string | number> = {},
  body?: unknown,
): Promise<{ status: number; body: any }> => {
  let url = await apiPath(page, action);
  for (const [key, value] of Object.entries(params)) {
    url = url.replace(`:${key}`, String(value));
  }
  return page.evaluate(
    async ({ url, method, body }) => {
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {}
      return { status: r.status, body: parsed };
    },
    { url, method, body },
  );
};

/**
 * A machine in a project, created over the API and enrolled the way its Bay
 * does it: the one-time token traded for the machine's own bearer. Nothing
 * connects, so it reads offline until a spec plays it with
 * {@link playMachine}.
 */
export const createMachineInProject = async (
  page: Page,
  baseURL: string,
  projectId: number,
  slug: string,
): Promise<{ id: string; token: string }> => {
  const created = await page.request.post(
    `/api/projects/${projectId}/machines`,
    { data: { slug } },
  );
  expect(created.ok(), await created.text()).toBe(true);
  const { machine, enrolmentToken } = (await created.json()) as {
    machine: { id: string };
    enrolmentToken: string;
  };
  const enrolled = await fetch(`${baseURL}/api/machines/enrol`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${enrolmentToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      version: "1.3.0",
      platform: "linux",
      arch: "x64",
    }),
  });
  expect(enrolled.ok, await enrolled.clone().text()).toBe(true);
  const { token } = (await enrolled.json()) as { token: string };
  return { id: machine.id, token };
};

/** One command Lore sends a machine down its link. */
export interface MachineCommandFrame {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
}

/** A machine a spec is playing, connected on `/ws/machines`. */
export interface PlayedMachine {
  /** Any client frame: an ack, a log slice. */
  send: (frame: Record<string, unknown>) => void;
  /** A running job's spec, pulled with the machine's bearer as Bay does. */
  jobSpec: (commandId: string) => Promise<{ key: string; mcpUrl: string }>;
  /** A job's `outcome.json`, uploaded before its terminal ack. */
  outcome: (
    commandId: string,
    outcome: Record<string, unknown>,
  ) => Promise<void>;
  /** Drops the link: the machine reads offline from then on. */
  close: () => Promise<void>;
}

/**
 * Play an enrolled machine over its real link: say hello, and on Lore's
 * welcome report an inventory whose jobs user has Claude Code (what makes a
 * machine one that runs agent jobs), and the gauges when given some.
 * `onCommand` answers what Lore asks of it; without it a command stays
 * unanswered.
 */
export const playMachine = async (
  baseURL: string,
  token: string,
  options: {
    gauges?: Record<string, number>;
    inventory?: Record<string, unknown>;
    onCommand?: (
      command: MachineCommandFrame,
      machine: PlayedMachine,
    ) => unknown;
  } = {},
): Promise<PlayedMachine> => {
  const socket = new WebSocket(
    `${baseURL.replace(/^http/, "ws")}/ws/machines`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  const send = (frame: Record<string, unknown>): void => {
    socket.send(JSON.stringify(frame));
  };
  const machineApi = (commandId: string, leaf: string): string =>
    `${baseURL}/api/machines/commands/${commandId}/${leaf}`;

  const played: PlayedMachine = {
    send,
    jobSpec: async (commandId) => {
      // Refused until the `running` ack has been recorded.
      let refusal = "";
      for (let attempt = 0; attempt < 50; attempt++) {
        const response = await fetch(machineApi(commandId, "job"), {
          headers: { authorization: `Bearer ${token}` },
        });
        if (response.ok) {
          return (await response.json()) as { key: string; mcpUrl: string };
        }
        refusal = `${response.status} ${await response.text()}`;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`the job spec was never served: ${refusal}`);
    },
    outcome: async (commandId, outcome) => {
      const form = new FormData();
      form.append(
        "file",
        new File([JSON.stringify(outcome)], "outcome.json", {
          type: "application/json",
        }),
      );
      const response = await fetch(machineApi(commandId, "result"), {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
      });
      if (!response.ok) {
        throw new Error(`${response.status} ${await response.text()}`);
      }
    },
    close: () =>
      new Promise<void>((done) => {
        if (socket.readyState === WebSocket.CLOSED) {
          done();
          return;
        }
        socket.on("close", () => done());
        socket.close();
      }),
  };

  await new Promise<void>((done, fail) => {
    const timer = setTimeout(
      () => fail(new Error("the played machine never completed its handshake")),
      20_000,
    );
    socket.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    socket.on("open", () =>
      send({
        type: "hello",
        version: "1.3.0",
        platform: "linux",
        arch: "x64",
        modules: ["runners", "apps", "metrics"],
        configRevision: 0,
      }),
    );
    socket.on("message", (raw) => {
      const frame = JSON.parse((raw as Buffer).toString("utf8")) as {
        type: string;
      } & MachineCommandFrame;
      if (frame.type === "command") {
        void options.onCommand?.(frame, played);
        return;
      }
      if (frame.type !== "welcome") return;
      send({
        type: "inventory",
        at: new Date().toISOString(),
        // The shape Bay sends: the host's own facts at the top level, each
        // module under its name.
        data: {
          runners: {
            user: "bay-jobs",
            asSelf: false,
            running: [],
            lanes: { write: 1, read: 1, chat: 2 },
            tools: [
              {
                name: "claude",
                kind: "agent",
                found: true,
                version: "2.1.0",
                signedIn: true,
                messages: true,
              },
            ],
          },
          ...options.inventory,
        },
      });
      if (options.gauges) {
        send({
          type: "stats",
          at: new Date().toISOString(),
          gauges: options.gauges,
        });
      }
      clearTimeout(timer);
      done();
    });
  });

  return played;
};

/**
 * Open the account dialog on a section, the way a link made outside the
 * dialog does: `/?account=<section>`, read on load, then stripped (#E140).
 * Returns the dialog, every assertion on a section scoped to it.
 *
 * Lands on the home page behind the dialog. A test that must keep the page it
 * is on opens the dialog from the user menu instead.
 */
export const openAccount = async (
  page: Page,
  section = "profile",
): Promise<ReturnType<Page["locator"]>> => {
  await page.goto(`/?account=${section}`);
  const dialog = page.locator('[data-slot="settings-dialog"]');
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  return dialog;
};

/**
 * The page fits its width, once the browser has laid it out there.
 *
 * Polled: right after `setViewportSize`, `innerWidth` is the new width while
 * the document still has the old layout, until the next frame runs the
 * resize. One read lands in between on a busy machine (#Q6260). A page that
 * does overflow stays that way, and still fails.
 */
export const expectNoSidewaysScroll = async (page: Page): Promise<void> => {
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      { message: `${page.url()} must not scroll sideways` },
    )
    .toBeLessThanOrEqual(1);
};
