import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import type { Browser, Page, Route } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  openAccount,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * The screenshots of Lore that alepha.dev shows: its product page and its
 * guides. Skipped unless `LORE_DOCS_SCREENSHOTS=1`, since it is a generator
 * rather than a test:
 *
 *   LORE_DOCS_SCREENSHOTS=1 yarn playwright test web/docs-screenshots.spec.ts
 *
 * It seeds the fictional `Acme` project (an online shop: storefront, API,
 * mobile app, payments) through the `lore` CLI and the sigil ingest, then
 * captures each page at 1440x900 in the Mona theme, light and dark, into
 * `docs/public/screenshots/lore`. The instance is the e2e worker's local Lore
 * on `:memory:`: no real project ever appears in a capture.
 */

const SHOTS = resolve(
  import.meta.dirname,
  "../../../../docs/public/screenshots/lore",
);
const ROOT = resolve(import.meta.dirname, "../../..");
const CLI = resolve(ROOT, "packages/@alepha/lore/src/bin/index.ts");

test.skip(
  !process.env.LORE_DOCS_SCREENSHOTS,
  "a generator: set LORE_DOCS_SCREENSHOTS=1 to write the screenshots",
);

interface Ctx {
  url: string;
  key: string;
  slug: string;
}

/**
 * Runs one `lore` command against the local instance, as the owner's key,
 * asking for JSON. A few commands (the release ones) print text only and
 * refuse `--output`: they are run again without it.
 */
const lore = async (
  ctx: Ctx,
  args: string[],
  stdin?: string,
): Promise<unknown> => {
  try {
    return await run(ctx, [...args, "--output", "json"], stdin);
  } catch (error) {
    if (!String(error).includes("Unknown flag: --output")) throw error;
    return run(ctx, args, stdin);
  }
};

/**
 * A flag value that starts with a dash (a Markdown list) reads as a flag of
 * its own: it is joined to its flag as `--flag=value` instead.
 */
const joinDashValues = (args: string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const next = args[i + 1];
    if (
      args[i].startsWith("--") &&
      next !== undefined &&
      next.startsWith("-") &&
      !/^--?[a-z][a-z-]*$/.test(next)
    ) {
      out.push(`${args[i]}=${next}`);
      i++;
    } else {
      out.push(args[i]);
    }
  }
  return out;
};

const run = (ctx: Ctx, args: string[], stdin?: string): Promise<unknown> =>
  new Promise((done, fail) => {
    const cli = spawn("node", [CLI, ...joinDashValues(args)], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: "development",
        LORE_URL: ctx.url,
        LORE_API_KEY: ctx.key,
        LORE_PROJECT: ctx.slug,
        CLAUDECODE: "",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
      },
      stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    if (stdin !== undefined) {
      cli.stdin?.end(stdin);
    }
    let out = "";
    let err = "";
    cli.stdout?.on("data", (d) => (out += d));
    cli.stderr?.on("data", (d) => (err += d));
    cli.on("error", fail);
    cli.on("close", (code) => {
      if (code !== 0) {
        fail(new Error(`lore ${args.join(" ")} exited ${code}\n${err}${out}`));
        return;
      }
      try {
        done(out.trim() ? JSON.parse(out) : {});
      } catch {
        done({ text: out });
      }
    });
  });

/** The `shortId` or `number` a create command answered with. */
const numberOf = (value: unknown): number => {
  const it = value as { shortId?: number; number?: number; id?: number };
  const n = it.shortId ?? it.number;
  if (typeof n !== "number") {
    throw new Error(`no number in ${JSON.stringify(value).slice(0, 300)}`);
  }
  return n;
};

/** The global id a create command answered with, for the HTTP API. */
const idOf = (value: unknown): number => {
  const it = value as { id?: number; quest?: { id?: number } };
  const n = it.id ?? it.quest?.id;
  if (typeof n !== "number") {
    throw new Error(`no id in ${JSON.stringify(value).slice(0, 300)}`);
  }
  return n;
};

/** A teammate: registered, named, invited by the owner and accepted. */
const addTeammate = async (
  browser: Browser,
  owner: Page,
  baseURL: string,
  slug: string,
  person: { label: string; firstName: string; lastName: string },
): Promise<Page> => {
  // A fixed address, as a real team has: each run is a fresh instance.
  const ctx = await browser.newContext({ baseURL });
  const member = {
    page: await ctx.newPage(),
    email: `${person.label}@acme.example`,
  };
  await registerAndVerify(member.page, member.email, "GoodPassw0rd");
  const named = await member.page.request.patch("/api/users/me", {
    data: {
      firstName: person.firstName,
      lastName: person.lastName,
      username: person.label,
    },
  });
  expect(named.ok(), await named.text()).toBe(true);
  await invite(owner, slug, member.email);
  await expect(async () => {
    const entries = await member.page.evaluate(async () => {
      const r = await fetch("/api/inbox", { credentials: "include" });
      const page = (await r.json()) as { items?: { href?: string }[] };
      return (page.items ?? []).map((it) => it.href);
    });
    expect(entries).toContain("/?account=invitations");
  }).toPass({ timeout: 60_000 });
  await openAccount(member.page, "invitations");
  const accepted = member.page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/invitations\/[^/]+\/accept$/.test(r.url()),
    { timeout: 20_000 },
  );
  await member.page.getByRole("button", { name: /^accept$/i }).click();
  expect((await accepted).ok()).toBe(true);
  return member.page;
};

const invite = async (owner: Page, slug: string, email: string) => {
  await owner.goto(`/${slug}/settings/members`);
  await owner.waitForLoadState("domcontentloaded");
  await owner.getByRole("button", { name: /^invite$/i }).click();
  await owner.getByPlaceholder("user@example.com").fill(email);
  const invited = owner.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
    { timeout: 20_000 },
  );
  await owner.getByRole("button", { name: /send invitation/i }).click();
  expect((await invited).ok()).toBe(true);
};

/** Mona, in light and dark: the theme every capture is taken in. */
const useMona = async (page: Page, url: string) => {
  await page.context().addCookies([
    {
      name: "alepha-ui",
      value: encodeURIComponent(
        JSON.stringify({
          mode: "system",
          theme: "mona",
          vision: "normal",
          sidebar: { collapsed: false },
        }),
      ),
      url,
    },
    {
      // The My quests pane, collapsed to its rail: the page is the subject.
      name: "lor.quests.log-collapsed",
      value: encodeURIComponent(JSON.stringify({ collapsed: true })),
      url,
    },
  ]);
};

const ONLY_SHOTS = process.env.LORE_DOCS_SHOTS
  ? new Set(
      process.env.LORE_DOCS_SHOTS.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
  : undefined;

const wantShot = (name: string) => !ONLY_SHOTS || ONLY_SHOTS.has(name);

const shoot = async (page: Page, name: string) => {
  if (!wantShot(name)) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle");
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` });
  }
  await page.emulateMedia({ colorScheme: "light" });
};

// -----------------------------------------------------------------------------
// The Acme project
// -----------------------------------------------------------------------------

const EPICS = [
  {
    key: "checkout",
    title: "Checkout v2: one page, saved cards, Apple Pay",
    description:
      "The checkout loses its three steps. Address, delivery and payment sit on one page, a returning customer pays with a saved card, and Apple Pay is offered on iOS.\n\n## Out of scope\n\n- Gift cards (next quarter)\n- Split payments",
  },
  {
    key: "search",
    title: "Search that forgives typos and ranks what sells",
    description:
      "Product search moves from SQL `LIKE` to the search index: typos are tolerated, synonyms are read from the merchandising table, and results are ranked by sales over the last 30 days.",
  },
  {
    key: "offline",
    title: "Mobile app: the cart survives being offline",
    description:
      "A cart built in the metro is still there above ground. Changes queue locally and replay against the API, with a conflict screen when a price or a stock level moved meanwhile.",
  },
];

interface QuestSeed {
  title: string;
  area: string;
  priority: "low" | "medium" | "high";
  tags: string[];
  epic?: string;
  release?: string;
  state?: "todo" | "doing" | "done";
  /** The teammate working it; the owner when absent. */
  who?: "theo" | "ines";
  objectives?: string[];
  description?: string;
}

const QUESTS: QuestSeed[] = [
  {
    title:
      "One-page checkout: address, delivery and payment on a single screen",
    area: "web",
    priority: "high",
    tags: ["feat"],
    epic: "checkout",
    release: "1.4.0",
    state: "doing",
    description:
      "Merge the three checkout steps into one page. Each block validates on its own, and the order summary stays visible on the right.\n\nDesign: see the *Checkout v2* folio.",
    objectives: [
      "Address block with postcode lookup",
      "Delivery options priced live",
      "Payment block reusing the saved-card list",
      "Order summary sticks on scroll",
    ],
  },
  {
    title: "Save a card at payment, behind the customer's consent",
    area: "payments",
    priority: "high",
    tags: ["feat"],
    epic: "checkout",
    release: "1.4.0",
    state: "done",
  },
  {
    title: "Offer Apple Pay on iOS Safari",
    area: "payments",
    priority: "medium",
    tags: ["feat"],
    epic: "checkout",
    release: "1.4.0",
    state: "todo",
  },
  {
    title: "Webhook retries double-charge a slow bank",
    area: "payments",
    priority: "high",
    tags: ["bug"],
    epic: "checkout",
    release: "1.4.0",
    state: "doing",
    who: "theo",
  },
  {
    title: "Typo-tolerant product search",
    area: "search",
    priority: "medium",
    tags: ["feat"],
    epic: "search",
    release: "1.5.0",
    state: "todo",
  },
  {
    title: "Rank search results by 30-day sales",
    area: "search",
    priority: "medium",
    tags: ["feat"],
    epic: "search",
    release: "1.5.0",
    state: "todo",
  },
  {
    title: "Read synonyms from the merchandising table",
    area: "search",
    priority: "low",
    tags: ["feat"],
    epic: "search",
    release: "1.5.0",
    state: "todo",
  },
  {
    title: "Queue cart changes while the app is offline",
    area: "mobile",
    priority: "high",
    tags: ["feat"],
    epic: "offline",
  },
  {
    title: "Conflict screen when a price moved while offline",
    area: "mobile",
    priority: "medium",
    tags: ["feat"],
    epic: "offline",
  },
  {
    title: "Product images missing on the mobile app",
    area: "mobile",
    priority: "high",
    tags: ["bug"],
    release: "1.4.0",
    state: "doing",
    who: "ines",
  },
  {
    title: "Dark mode for the storefront",
    area: "web",
    priority: "low",
    tags: ["feat"],
    release: "1.5.0",
    state: "todo",
  },
  {
    title: "Order history is slow for customers with 500+ orders",
    area: "api",
    priority: "medium",
    tags: ["bug", "perf"],
    release: "1.4.0",
    state: "todo",
  },
  {
    title: "Export orders as CSV for accounting",
    area: "api",
    priority: "low",
    tags: ["feat"],
    release: "1.4.0",
    state: "todo",
  },
  {
    title: "Idempotent order creation",
    area: "api",
    priority: "high",
    tags: ["feat"],
    release: "1.3.0",
    state: "done",
  },
  {
    title: "Rate-limit the password reset endpoint",
    area: "api",
    priority: "high",
    tags: ["security"],
    release: "1.3.0",
    state: "done",
  },
  {
    title: "Push notification when an order ships",
    area: "mobile",
    priority: "medium",
    tags: ["feat"],
    release: "1.3.0",
    state: "done",
  },
  {
    title: "Fix the cart badge count after a sign-in",
    area: "web",
    priority: "medium",
    tags: ["bug"],
    release: "1.3.0",
    state: "done",
  },
  {
    title: "Upgrade the payment SDK to v5",
    area: "payments",
    priority: "medium",
    tags: ["chore"],
    release: "1.3.0",
    state: "done",
  },
  {
    title: "Gift cards at checkout",
    area: "payments",
    priority: "low",
    tags: ["feat"],
  },
  {
    title: "Wishlist shared by link",
    area: "web",
    priority: "low",
    tags: ["feat"],
  },
];

const FOLIOS = {
  architecture: [
    {
      title: "System overview",
      summary:
        "The storefront, the API, the mobile app and what sits between them.",
      pinned: true,
      content: `The shop is three deployables: the **web** storefront, the **api** and the **mobile** app. They share one database and one queue.

\`\`\`mermaid
flowchart LR
  Web[Web storefront] --> API
  Mobile[Mobile app] --> API
  API --> DB[(Postgres)]
  API --> Queue
  Queue --> Worker[Order worker]
  Worker --> PSP[Payment provider]
\`\`\`

## Where to look

- Payments and orders: *Payment flow*
- Why order creation is safe to retry: *ADR 004: Idempotency keys*
- How we work: *Team conventions*
- When something breaks: *On-call runbook*

## Environments

| Environment | Address | Deploys from |
| --- | --- | --- |
| production | shop.acme.example | a published release |
| staging | staging.acme.example | the main branch |`,
    },
    {
      title: "Payment flow",
      summary:
        "From the pay button to a captured payment, and where it retries.",
      content: `1. The storefront asks the API for a payment intent.
2. The customer confirms with the provider's widget.
3. The provider calls our webhook; the **order worker** captures and marks the order paid.

A webhook can arrive twice: the worker keys every capture on the order's idempotency key.`,
    },
  ],
  decisions: [
    {
      title: "ADR 004: Idempotency keys",
      summary:
        "Why every order write carries a key, and what the API answers to a replay.",
      content: `**Status:** accepted

A retried request must never create a second order. Every write to \`/orders\` carries an \`Idempotency-Key\`; a replay with the same key answers the first response, byte for byte, for 24 hours.`,
    },
  ],
  runbooks: [
    {
      title: "On-call runbook",
      summary: "What to check first when the shop is down or slow.",
      content: `1. Open **Uptime**: is it one app or all of them?
2. Open **Errors**, sorted by count: a new error since the last deploy is the first suspect.
3. Roll back from the app's Deploys tab if the last release is the cause.`,
    },
  ],
  product: [
    {
      title: "Team conventions",
      summary: "Branches, reviews and how a quest becomes a release.",
      content: `- One quest, one branch, one pull request.
- A pull request names its quest: \`#Q12\`.
- A release is cut when its quests are done, never on a date.`,
    },
  ],
};

const FEEDBACK = [
  {
    title: "I can't find the size guide on mobile",
    description:
      "On my phone the size guide link is hidden behind the reviews. I ordered the wrong size twice.",
    type: "bug",
  },
  {
    title: "Pay with PayPal",
    description: "I don't want to type my card on every site. PayPal please!",
    type: "idea",
  },
  {
    title: "The promo code field disappeared",
    description:
      "Since this morning there is no promo code field at checkout, on Firefox.",
    type: "bug",
  },
  {
    title: "Notify me when an item is back in stock",
    description: "The red sneakers in 42 are always out of stock.",
    type: "idea",
  },
];

const ERRORS = [
  {
    name: "TypeError",
    message: "Cannot read properties of undefined (reading 'items')",
    path: "/checkout",
    count: 23,
  },
  {
    name: "HttpError",
    message: "POST /api/payments failed with 502",
    path: "/checkout",
    count: 9,
  },
  {
    name: "RangeError",
    message: "Invalid page size: 0",
    path: "/api/products",
    count: 6,
  },
  {
    name: "TimeoutError",
    message: "Payment provider did not answer within 10s",
    path: "/api/pay",
    count: 4,
  },
  {
    name: "ChunkLoadError",
    message: "Loading chunk 214 failed",
    path: "/products/sneakers",
    count: 3,
  },
];

const PAGES = [
  ["/", 420],
  ["/products/sneakers", 260],
  ["/products/jackets", 180],
  ["/cart", 140],
  ["/checkout", 95],
  ["/account/orders", 60],
] as const;

test.describe("docs screenshots", () => {
  test("seed Acme and capture every page", async ({
    page,
    baseURL,
    browser,
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    await registerAndVerify(page, "maya@acme.example", "GoodPassw0rd");
    // A person's name on every avatar and byline, not the generated handle.
    const named = await page.request.patch("/api/users/me", {
      data: { firstName: "Maya", lastName: "Laurent", username: "maya" },
    });
    expect(named.ok(), await named.text()).toBe(true);
    const project = await createProjectViaWizard(page, "Acme");
    await setCapability(page, project.id, "plan", {
      options: {
        epics: true,
        releases: true,
        feedback: true,
        requirements: true,
      },
    });
    await setCapability(page, project.id, "remember", { options: {} });
    await setCapability(page, project.id, "ship", {
      options: { track: true, uptime: true },
    });
    await setCapability(page, project.id, "chat", { options: {} });
    await setCapability(page, project.id, "reports", { options: {} });
    await setCapability(page, project.id, "prompts", { options: {} });

    // --- The team -----------------------------------------------------------

    const team = {
      theo: await addTeammate(browser, page, baseURL!, project.slug, {
        label: "theo",
        firstName: "Théo",
        lastName: "Martin",
      }),
      ines: await addTeammate(browser, page, baseURL!, project.slug, {
        label: "ines",
        firstName: "Inès",
        lastName: "Petit",
      }),
    };
    await invite(page, project.slug, "sam@acme.example");
    await page.goto(`/${project.slug}`);

    const { token } = await apiPost<{ token: string }>(page, "createApiKey", {
      name: "docs screenshots",
    });
    const ctx: Ctx = { url: baseURL!, key: token, slug: project.slug };

    // --- Releases, epics and quests ---------------------------------------

    for (const [tag, description] of [
      ["1.3.0", "Idempotent orders, shipping notifications, payment SDK v5."],
      ["1.4.0", "Checkout v2 and the mobile fixes."],
      ["1.5.0", "Search that forgives typos."],
    ] as const) {
      await lore(ctx, [
        "releases",
        "create",
        "--tag",
        tag,
        "--description",
        description,
      ]);
    }

    const epicNumbers: Record<string, number> = {};
    for (const epic of EPICS) {
      epicNumbers[epic.key] = numberOf(
        await lore(ctx, [
          "epic",
          "create",
          "--title",
          epic.title,
          "--description",
          epic.description,
        ]),
      );
    }
    for (const key of ["checkout", "search"]) {
      await lore(ctx, [
        "epic",
        "set",
        "status",
        String(epicNumbers[key]),
        "--status",
        "ready",
      ]);
    }

    const questNumbers: number[] = [];
    const questIds: number[] = [];
    for (const quest of QUESTS) {
      const args = [
        "quest",
        "create",
        "--title",
        quest.title,
        "--area",
        quest.area,
        "--priority",
        quest.priority,
      ];
      for (const tag of quest.tags) args.push("--tag", tag);
      for (const objective of quest.objectives ?? []) {
        args.push("--objective", objective);
      }
      if (quest.description) args.push("--description", quest.description);
      if (quest.epic) args.push("--epic", String(epicNumbers[quest.epic]));
      if (quest.release) args.push("--release", quest.release);
      const made = await lore(ctx, args);
      questNumbers.push(numberOf(made));
      questIds.push(idOf(made));
    }
    // Worked only once every quest is filed: an epic's plan freezes at the
    // first accepted quest, and a frozen epic takes no new quest.
    for (const [index, quest] of QUESTS.entries()) {
      const n = questNumbers[index];
      if (quest.who) {
        const res = await team[quest.who].request.post(
          `/api/acceptQuest/${questIds[index]}`,
          { data: {} },
        );
        expect(res.ok(), await res.text()).toBe(true);
        continue;
      }
      if (quest.state === "doing" || quest.state === "done") {
        await lore(ctx, ["quest", "accept", String(n)]);
      }
      if (quest.state === "done") {
        await lore(ctx, [
          "quest",
          "complete",
          String(n),
          "--message",
          "Shipped, with its tests.",
          "--commit",
          (n * 7919).toString(16).padStart(7, "a").slice(0, 7),
        ]);
      }
    }
    await lore(ctx, ["releases", "publish", "--tag", "1.3.0"]);
    await lore(ctx, ["releases", "set", "default", "--tag", "1.4.0"]);

    const featured = questNumbers[0];
    await lore(ctx, [
      "quest",
      "comment",
      "add",
      String(featured),
      "--body",
      "The postcode lookup answers in 80 ms on staging. Moving on to the delivery block.",
    ]);
    await lore(ctx, [
      "quest",
      "comment",
      "add",
      String(featured),
      "--as",
      "claude-code",
      "--body",
      "Read *Payment flow* and *ADR 004* first. The saved-card list is already exposed by `GET /api/cards`; I will reuse it rather than add a second endpoint.",
    ]);

    // --- Folios -------------------------------------------------------------

    const folioNumbers: Record<string, number> = {};
    for (const [dir, folios] of Object.entries(FOLIOS)) {
      const name = dir.charAt(0).toUpperCase() + dir.slice(1);
      const directory = numberOf(
        await lore(ctx, ["directory", "create", name]),
      );
      for (const folio of folios) {
        const args = [
          "folio",
          "create",
          "--title",
          folio.title,
          "--summary",
          folio.summary,
          "--content",
          folio.content,
          "--directory",
          String(directory),
        ];
        if ("pinned" in folio && folio.pinned) args.push("--pinned");
        folioNumbers[folio.title] = numberOf(await lore(ctx, args));
      }
    }

    const table = numberOf(
      await lore(ctx, [
        "folio",
        "create",
        "--type",
        "table",
        "--title",
        "Payment providers compared",
        "--summary",
        "The four providers we looked at for Checkout v2.",
        "--column",
        "Provider:text",
        "--column",
        "Fee per payment:text",
        "--column",
        "Apple Pay:checkbox",
        "--column",
        "Payout days:number",
        "--column",
        "Status:select:Chosen|Shortlisted|Rejected",
      ]),
    );
    await lore(ctx, [
      "folio",
      "row",
      "add",
      String(table),
      "--rows",
      JSON.stringify([
        {
          Provider: "Northpay",
          "Fee per payment": "1.4% + 0.25 €",
          "Apple Pay": true,
          "Payout days": 2,
          Status: "Chosen",
        },
        {
          Provider: "Cardway",
          "Fee per payment": "1.5% + 0.20 €",
          "Apple Pay": true,
          "Payout days": 3,
          Status: "Shortlisted",
        },
        {
          Provider: "Paylink",
          "Fee per payment": "1.9%",
          "Apple Pay": false,
          "Payout days": 7,
          Status: "Rejected",
        },
        {
          Provider: "Moneta",
          "Fee per payment": "1.2% + 0.30 €",
          "Apple Pay": true,
          "Payout days": 5,
          Status: "Shortlisted",
        },
      ]),
    ]);

    const month = new Date();
    const day = (d: number) =>
      new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), d))
        .toISOString()
        .slice(0, 10);
    const calendar = numberOf(
      await lore(ctx, [
        "folio",
        "create",
        "--type",
        "calendar",
        "--title",
        "Release calendar",
        "--summary",
        "Freezes, releases and the promotions they have to be ready for.",
        "--column",
        "Event:text",
        "--column",
        "Date:date",
        "--column",
        "Kind:select:Release|Freeze|Promotion",
      ]),
    );
    await lore(ctx, [
      "folio",
      "row",
      "add",
      String(calendar),
      "--rows",
      JSON.stringify([
        { Event: "Code freeze 1.4.0", Date: day(6), Kind: "Freeze" },
        { Event: "Release 1.4.0", Date: day(10), Kind: "Release" },
        { Event: "Spring sale", Date: day(14), Kind: "Promotion" },
        { Event: "Code freeze 1.5.0", Date: day(20), Kind: "Freeze" },
        { Event: "Release 1.5.0", Date: day(24), Kind: "Release" },
        // Next month's, so the dashboard's "what comes next" is never empty.
        { Event: "Code freeze 1.6.0", Date: day(36), Kind: "Freeze" },
        { Event: "Release 1.6.0", Date: day(40), Kind: "Release" },
        { Event: "Summer sale", Date: day(45), Kind: "Promotion" },
      ]),
    ]);

    // --- Feedback -------------------------------------------------------------

    for (const item of FEEDBACK) {
      await lore(ctx, [
        "feedback",
        "submit",
        "--title",
        item.title,
        "--description",
        item.description,
        "--type",
        item.type,
      ]);
    }

    // --- Apps, telemetry and uptime -------------------------------------------

    const wantShipSeed =
      !ONLY_SHOTS ||
      [
        "apps",
        "app-analytics",
        "healthchecks",
        "errors",
        "error-page",
        "error-trust",
        "error-thread",
        "notifications-bell",
        "notifications-member",
      ].some((name) => ONLY_SHOTS.has(name));

    if (wantShipSeed) {
      for (const [app, env, url] of [
        ["web", "production", "https://shop.acme.example"],
        ["web", "staging", "https://staging.acme.example"],
        ["api", "production", "https://api.acme.example"],
      ] as const) {
        await lore(ctx, [
          "apps",
          "instance",
          "create",
          "--app",
          app,
          "--env",
          env,
          "--url",
          url,
        ]);
      }
      const sigil = (await lore(ctx, [
        "sigil",
        "create",
        "--app",
        "web",
        "--env",
        "production",
      ])) as {
        token?: string;
        sigil?: { token?: string };
      };
      const sigilToken = sigil.token ?? sigil.sigil?.token;
      expect(sigilToken, "the sigil's token").toBeTruthy();

      const ingest = async (data: unknown) => {
        const res = await page.request.post(`${baseURL}/sigils/ingest`, {
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${sigilToken}`,
          },
          data,
        });
        expect(res.status()).toBe(204);
      };
      const countries = ["FR", "DE", "ES", "GB", "US", "BE"];
      const devices = ["mobile", "desktop", "mobile", "tablet"];
      let visitor = 0;
      for (const [path, views] of PAGES) {
        for (let batch = 0; batch < Math.ceil(views / 20); batch++) {
          visitor++;
          await ingest({
            views: Array.from({ length: 20 }, (_, i) => ({
              path,
              entry: i === 0,
              referrer:
                i === 0
                  ? ["google.com", "instagram.com", ""][visitor % 3]
                  : undefined,
            })),
            engagements: [{ path }],
            vitals: [
              { path, metric: "lcp", value: 1400 + (visitor % 9) * 180 },
            ],
            country: countries[visitor % countries.length],
            device: devices[visitor % devices.length],
            browser: ["chrome", "safari", "firefox"][visitor % 3],
            os: ["ios", "android", "macos", "windows"][visitor % 4],
            visitor: `v-${visitor}`,
            host: "shop.acme.example",
          });
        }
      }
      for (const error of ERRORS) {
        await ingest({
          errors: [
            {
              name: error.name,
              message: error.message,
              stack: `${error.name}: ${error.message}\n    at render (https://shop.acme.example/assets/app.js:42:10)\n    at commit (https://shop.acme.example/assets/vendor.js:1180:3)`,
              sourceUrl: `https://shop.acme.example${error.path}`,
              origin: "client",
              count: error.count,
            },
          ],
          host: "shop.acme.example",
        });
      }

      // Push monitors: a worker that checks in, so a capture shows real
      // receipts and no address of this local instance.
      const pushUrlOf = (value: unknown): string => {
        const found = JSON.stringify(value).match(/"(up_[A-Za-z0-9_-]+)"/);
        if (!found) {
          throw new Error(
            `no push token in ${JSON.stringify(value).slice(0, 600)}`,
          );
        }
        return `${baseURL}/uptime/push/${found[1]}`;
      };
      for (const [app, name, interval, pushes] of [
        ["web", "Checkout worker", "300", 6],
        ["api", "Nightly backup", "86400", 2],
      ] as const) {
        const made = await lore(ctx, [
          "monitor",
          "create",
          "--app",
          app,
          "--env",
          "production",
          "--name",
          name,
          "--kind",
          "push",
          "--interval-secs",
          interval,
        ]);
        const pushUrl = pushUrlOf(made);
        for (let i = 0; i < pushes; i++) {
          const res = await page.request.get(pushUrl);
          expect(res.ok(), `push ${name}: ${res.status()}`).toBe(true);
          await page.waitForTimeout(250);
        }
      }

      // --- The first error's thread, and who is notified of what -------------

      await lore(ctx, [
        "error",
        "comment",
        "add",
        "1",
        "--body",
        "Started with 1.4.0-rc.2: the cart is empty for a guest who signed in during checkout.",
      ]);
      await lore(ctx, [
        "error",
        "comment",
        "add",
        "1",
        "--as",
        "claude-code",
        "--body",
        "`items` is read before the merged cart loads. Guarding `cart?.items` fixes the crash; the real fix is to await the merge in `useCheckout`.",
      ]);
    }

    for (const [event, channels] of [
      ["monitor.down", "inapp,email"],
      ["error.new", "inapp"],
      ["feedback.submitted", "inapp"],
    ] as const) {
      await lore(ctx, [
        "subscription",
        "set",
        "--event",
        event,
        "--channels",
        channels,
      ]).catch(() => {});
    }
    await lore(
      ctx,
      [
        "channel",
        "add",
        "--kind",
        "webhook",
        "--name",
        "Ops webhook",
        "--url-stdin",
      ],
      "https://hooks.acme.example/lore",
    ).catch(() => {});

    // --- Chat rooms, direct messages, and scripted assistant -----------------

    await lore(ctx, [
      "chat",
      "message",
      "send",
      "general",
      `Checkout v2 is moving fast — see #Q${featured} and #F${folioNumbers["System overview"]}.`,
    ]);
    const theoSend = await team.theo.request.post(
      `/api/projects/${project.id}/chat/rooms/general/messages`,
      {
        data: {
          body: `Confirmed webhook idempotency against #E${epicNumbers.checkout}. Ready for a quick review before 1.4.0.`,
        },
      },
    );
    if (!theoSend.ok()) {
      // Fallback: look up general room id and post directly.
      const roomsRes = await team.theo.request.get(
        `/api/projects/${project.id}/chat/rooms`,
      );
      if (roomsRes.ok()) {
        const list = (await roomsRes.json()) as {
          items?: Array<{ id: string; name: string }>;
        };
        const general = list.items?.find((r) => r.name === "general");
        if (general) {
          await team.theo.request.post(
            `/api/projects/${project.id}/chat/rooms/${general.id}/messages`,
            {
              data: {
                body: `Confirmed webhook idempotency against #E${epicNumbers.checkout}. Ready for a quick review before 1.4.0.`,
              },
            },
          );
        }
      }
    }
    await lore(ctx, [
      "chat",
      "message",
      "send",
      "--to",
      "theo",
      "Can you double-check the Apple Pay fallback on Safari before we cut 1.4.0?",
    ]);

    // Script assistant endpoints so the mode switch shows Agents, the top bar
    // shows Talk to Lore, and we can capture the floating card and Agents mode.
    const convPinnedId = "00000000-0000-4000-8000-000000000011";
    const convTodayId = "00000000-0000-4000-8000-000000000012";
    const convYesterdayId = "00000000-0000-4000-8000-000000000013";
    const nowMs = Date.now();
    const todayIso = new Date(nowMs - 5 * 60_000).toISOString();
    const yesterdayIso = new Date(nowMs - 26 * 3600_000).toISOString();
    const pinnedIso = new Date(nowMs - 48 * 3600_000).toISOString();

    const assistantConversations = {
      items: [
        {
          id: convPinnedId,
          title: "Release 1.4.0 readiness checklist",
          updatedAt: pinnedIso,
          agent: "lore",
          status: "idle",
          warm: false,
          pinned: true,
          pinnedAt: pinnedIso,
        },
        {
          id: convTodayId,
          title: "Check the checkout retry logic in ./src",
          updatedAt: todayIso,
          agent: "lore",
          status: "idle",
          warm: true,
          pinned: false,
        },
        {
          id: convYesterdayId,
          title: "Summarize Checkout v2 epic gaps",
          updatedAt: yesterdayIso,
          agent: "lore",
          status: "idle",
          warm: false,
          pinned: false,
        },
      ],
      hasMore: false,
    };

    const assistantSession = {
      agent: "lore",
      machineSlug: "acme-builder",
      runner: "claude",
      model: "claude-sonnet-4-6",
      availableModels: ["claude-sonnet-4-6", "claude-opus-4-6"],
      source: "read",
      defaultSource: "read",
      workspace: "chat-00000012",
      ref: "main",
      commit: "7a4e91c82b0f13d",
      turns: 2,
      lastTurnMs: 12400,
      contextTokens: 18400,
      contextWindow: 200000,
      skills: [],
      warm: true,
      activeStatus: "idle",
    };

    const assistantMessages = {
      // `listChatMessages` returns newest-first; the client reverses into
      // chronological display order (user prompt first, assistant reply below).
      items: [
        {
          id: "00000000-0000-4000-8000-000000000102",
          roomId: convTodayId,
          createdAt: todayIso,
          agent: "lore",
          body: `The checkout retry helper in \`src/billing/retry.ts\` caps exponential backoff at **8 s** (\`MAX_RETRIES = 3\`) and all 4 unit tests pass.\n\nTwo items remain for #Q${featured} before release 1.4.0:\n\n1. **Add jitter on \`429\` responses** (\`src/billing/retry.ts:42\`) so concurrent retries do not synchronize.\n2. **Forward the \`Idempotency-Key\` header** on retried webhook deliveries (see #F${folioNumbers["ADR 004: Idempotency keys"]}).`,
          references: [
            `#Q${featured}`,
            `#F${folioNumbers["ADR 004: Idempotency keys"]}`,
          ],
          mentions: [],
          reactions: [],
          attachments: [],
          agentRun: {
            status: "done",
            mentionerId: "00000000-0000-4000-8000-000000000099",
            durationMs: 12400,
            tools: [
              {
                id: "step-1",
                name: "quest_get",
                kind: "mcp",
                target: `#Q${featured}`,
                status: "done",
                durationMs: 180,
                input: `{"shortId": ${featured}}`,
                output:
                  "One-page checkout: address, delivery and payment on a single screen (in_progress)",
              },
              {
                id: "step-2",
                name: "host_grep",
                kind: "search",
                target: "MAX_RETRIES",
                status: "done",
                durationMs: 320,
                input: '{"pattern": "MAX_RETRIES", "path": "src/billing"}',
                output:
                  "src/billing/retry.ts:12: export const MAX_RETRIES = 3;",
              },
              {
                id: "step-3",
                name: "host_read",
                kind: "read",
                target: "src/billing/retry.ts",
                status: "done",
                durationMs: 210,
                input: '{"path": "src/billing/retry.ts"}',
                output:
                  "export async function withRetry(fn, opts) {\n  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) { ... }\n}",
              },
            ],
          },
        },
        {
          id: "00000000-0000-4000-8000-000000000101",
          roomId: convTodayId,
          createdAt: new Date(nowMs - 6 * 60_000).toISOString(),
          authorId: "00000000-0000-4000-8000-000000000099",
          body: `Check the checkout retry logic in \`./src\` against #Q${featured} and summarize what still needs work for 1.4.0.`,
          references: [`#Q${featured}`],
          mentions: [],
          reactions: [],
          attachments: [],
        },
      ],
      hasMore: false,
    };

    const scriptedActions = new Set([
      "getAssistantStatus",
      "listAssistantConversations",
      "getAssistantSession",
    ]);

    await page.route("**/api/projects/*/chat/assistant/status", (route) =>
      route.fulfill({ json: { enabled: true, allowed: true } }),
    );
    await page.route(
      "**/api/projects/*/chat/assistant/conversations**",
      (route) => route.fulfill({ json: assistantConversations }),
    );
    await page.route("**/api/projects/*/chat/assistant/session**", (route) =>
      route.fulfill({ json: assistantSession }),
    );
    await page.route(
      `**/api/projects/*/chat/rooms/${convTodayId}/messages**`,
      (route) => route.fulfill({ json: assistantMessages }),
    );
    await page.route(
      `**/api/projects/*/chat/rooms/${convPinnedId}/messages**`,
      (route) => route.fulfill({ json: assistantMessages }),
    );
    await page.route("**/api/_batch**", async (route: Route) => {
      const calls = (route.request().postDataJSON() ?? []) as Array<{
        action: string;
        params?: { roomId?: string };
      }>;
      const isAssistantRoomMsg = (call: {
        action: string;
        params?: { roomId?: string };
      }) =>
        call.action === "listChatMessages" &&
        (call.params?.roomId === convTodayId ||
          call.params?.roomId === convPinnedId);
      const matches = (call: {
        action: string;
        params?: { roomId?: string };
      }) => scriptedActions.has(call.action) || isAssistantRoomMsg(call);
      if (!calls.some(matches)) return route.continue();
      const forward = calls.filter((call) => !matches(call));
      let response: Awaited<ReturnType<Route["fetch"]>> | undefined;
      let forwarded: Array<Record<string, unknown>> = [];
      if (forward.length > 0) {
        try {
          response = await route.fetch({ postData: JSON.stringify(forward) });
          forwarded = (await response.json()) as Array<Record<string, unknown>>;
        } catch {
          return;
        }
      }
      const results: Array<Record<string, unknown>> = [];
      for (const call of calls) {
        if (!matches(call)) {
          results.push(forwarded.shift() ?? {});
          continue;
        }
        const data =
          call.action === "getAssistantStatus"
            ? { enabled: true, allowed: true }
            : call.action === "listAssistantConversations"
              ? assistantConversations
              : call.action === "getAssistantSession"
                ? assistantSession
                : assistantMessages;
        results.push({ action: call.action, status: 200, data });
      }
      await route
        .fulfill(response ? { response, json: results } : { json: results })
        .catch(() => {});
    });

    // --- Captures -------------------------------------------------------------

    await useMona(page, baseURL!);
    const slug = project.slug;

    await page.goto(`/${slug}`);
    await expect(
      page
        .getByTestId("project-mode-switch")
        .getByRole("link", { name: /^Bots/ }),
    ).toBeVisible({ timeout: 15_000 });
    await shoot(page, "dashboard");

    if (
      wantShot("assistant-float") ||
      wantShot("assistant-harness") ||
      wantShot("assistant-trace")
    ) {
      // Open Agents mode first so the seeded conversation loads into the shared runtime.
      await page
        .getByTestId("project-mode-switch")
        .getByRole("link", { name: /^Bots/ })
        .click();
      await page.waitForURL((url) =>
        url.pathname.startsWith(`/${slug}/sessions`),
      );
      await expect(page.getByTestId("agents-group-pinned")).toBeVisible({
        timeout: 15_000,
      });
      await page
        .getByTestId("agents-group-today")
        .getByRole("button", { name: /checkout retry logic/i })
        .click();
      await expect(page.getByText(/caps exponential backoff/i)).toBeVisible({
        timeout: 15_000,
      });
      await shoot(page, "assistant-harness");

      if (wantShot("assistant-trace")) {
        await page
          .getByTestId("ai-chat-tool-trace")
          .getByRole("button")
          .first()
          .click();
        await expect(
          page.getByTestId("ai-chat-tool-trace-steps"),
        ).toBeVisible();
        await shoot(page, "assistant-trace");
      }

      if (wantShot("assistant-float")) {
        await page.getByTestId("assistant-float-button").click();
        await page.waitForURL((url) => url.pathname === `/${slug}`);
        await expect(page.getByTestId("ai-chat-float")).toBeVisible({
          timeout: 15_000,
        });
        await shoot(page, "assistant-float");
        await page.keyboard.press("Escape");
      }
    }

    if (wantShot("chat")) {
      await page.goto(`/${slug}/chat/general`);
      await expect(page.getByTestId("chat-conversation")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("chat-direct-row")).toHaveCount(1, {
        timeout: 15_000,
      });
      await shoot(page, "chat");
    }

    if (wantShot("quests") || wantShot("board")) {
      await page.goto(`/${slug}/quests`);
      await shoot(page, "quests");

      if (wantShot("board")) {
        await page
          .getByTestId("quests-view-tabs")
          .getByRole("tab", { name: "Board" })
          .click();
        await expect(page.getByTestId("kanban-board")).toBeVisible({
          timeout: 15_000,
        });
        await shoot(page, "board");
      }
    }

    for (const [path, name] of [
      [`quests/${featured}`, "quest"],
      [`epics/${epicNumbers.checkout}`, "epic"],
      ["releases", "releases"],
      [`folios/${folioNumbers["System overview"]}`, "folios"],
      [`folios/${table}`, "folio-table"],
      [`folios/${calendar}`, "folio-calendar"],
      ["feedback", "feedback-inbox"],
      ["apps/web/production/analytics", "app-analytics"],
      ["apps", "apps"],
      ["apps/web/production/uptime", "healthchecks"],
      ["reports", "reports"],
      ["settings/capabilities", "capabilities"],
      ["settings/members", "members"],
      ["settings/ranks", "ranks"],
      ["settings/notifications", "notifications"],
      ["settings/prompts", "prompts"],
      ["request", "feedback-form"],
    ] as const) {
      if (!wantShot(name)) continue;
      await page.goto(`/${slug}/${path}`);
      await shoot(page, name);
    }

    if (
      wantShot("errors") ||
      wantShot("error-page") ||
      wantShot("error-trust") ||
      wantShot("error-thread")
    ) {
      await page.goto(`/${slug}/errors`);
      await shoot(page, "errors");
      if (
        wantShot("error-page") ||
        wantShot("error-trust") ||
        wantShot("error-thread")
      ) {
        await page.getByTestId("error-open").first().click();
        await page.waitForURL(/\/errors\/[^/]+$/, { timeout: 15_000 });
        await shoot(page, "error-page");
        await page
          .getByText("No agent reads this error yet")
          .scrollIntoViewIfNeeded();
        await shoot(page, "error-trust");
        await page.getByText(/real fix is to await/).scrollIntoViewIfNeeded();
        await shoot(page, "error-thread");
      }
    }

    // The Channels tab, with its webhook channel.
    if (wantShot("notifications-channels")) {
      await page.goto(`/${slug}/settings/notifications/channels`);
      await page.getByText("Ops webhook").first().waitFor();
      await shoot(page, "notifications-channels");
    }

    // Notify someone, with a teammate picked under Notify.
    if (wantShot("notifications-member")) {
      await page.goto(`/${slug}/settings/notifications`);
      await page.getByRole("button", { name: "Notify someone" }).click();
      const form = page.getByTestId("notification-form");
      await form.getByRole("combobox", { name: "When" }).click();
      await page.getByRole("option", { name: "Monitor down" }).click();
      await form.getByRole("combobox", { name: /^Only for/ }).click();
      await page.getByRole("option", { name: "Checkout worker" }).click();
      await form.getByRole("combobox", { name: "Notify" }).click();
      await page.getByRole("option", { name: /Théo Martin/ }).click();
      await shoot(page, "notifications-member");
      await page.keyboard.press("Escape");
    }

    // A monitor's bell, turned on, then opened again: how, and of what.
    if (wantShot("notifications-bell")) {
      await page.goto(`/${slug}/apps/web/production/uptime`);
      const bell = page.getByTestId("monitor-subscription-bell");
      await bell.click();
      await page.getByTestId("subscription-bell-confirm").click();
      await expect(bell).toHaveAttribute("data-subscribed", "true");
      await bell.click();
      await page.getByRole("dialog").waitFor();
      await shoot(page, "notifications-bell");
      await page.keyboard.press("Escape");
    }

    // The release calendar on the dashboard, as what comes next.
    if (wantShot("dashboard-folio")) {
      await page.goto(`/${slug}/folios/${calendar}`);
      await page.getByTestId("folio-more").click();
      await page.getByRole("menuitem", { name: "Add to dashboard…" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Dashboard" })
        .click();
      await expect(
        page.getByText(/^(Added to Dashboard\.|Dashboard was customized)/),
      ).toBeVisible();
      await page.goto(`/${slug}`);
      await page.getByText("Code freeze 1.6.0").scrollIntoViewIfNeeded();
      await shoot(page, "dashboard-folio");
    }

    if (wantShot("api-keys")) {
      await openAccount(page, "keys");
      await shoot(page, "api-keys");
    }

    // The importer, with its preview, before anything is written.
    if (wantShot("folio-table-import")) {
      const csv = test.info().outputPath("shipping-rates.csv");
      writeFileSync(
        csv,
        "Zone,Carrier,Price,Days\nFrance,Colissimo,4.90,2\nFrance,Chronopost,9.90,1\nEurope,DHL,12.50,3\nWorld,DHL Express,29.00,5\n",
      );
      await page.goto(`/${slug}/folios`);
      await page.getByTestId("folio-tree-new").click();
      await page.getByRole("menuitem", { name: "Import CSV…" }).click();
      await page
        .locator('[role="dialog"] input[type="file"]')
        .setInputFiles(csv);
      await page.getByRole("button", { name: /Import 4 rows/ }).waitFor();
      await shoot(page, "folio-table-import");
      await page.keyboard.press("Escape");
    }

    if (wantShot("new-project")) {
      await page.goto("/new-project");
      await page.locator('input[type="text"]').first().fill("Acme Mobile");
      await page.getByRole("button", { name: /^next$/i }).click();
      // Next sat where a row now is: no row is drawn hovered.
      await page.mouse.move(0, 0);
      await shoot(page, "new-project");
    }
  });
});
