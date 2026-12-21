/**
 * Seeds a local Lore with an administrator and a fictional project, `Acme`,
 * so a dev server has something to show without any production data.
 *
 *   yarn seed                      # against http://localhost:3303
 *   yarn seed http://localhost:3398
 *
 * Run it once the dev server is up (`yarn dev`). It works on any empty dev
 * database and is safe to run again: an existing account is signed in to, an
 * existing `acme` project is left as it is.
 *
 * The administrator is `ADMIN_EMAIL` (from `.env`, `admin@alepha.dev` by
 * default) with the password `Lore-dev-1234`, and the first account of an
 * empty database is the administrator anyway. Verification codes are read
 * from the dev mail directory, `node_modules/.alepha/emails`, as the e2e
 * suite does.
 *
 * Everything after the account and its API key goes through the `lore` CLI,
 * so the seed also exercises the commands an agent uses. The key is printed
 * at the end: export it as `LORE_API_KEY` to drive the local instance with
 * `lore` yourself.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { seedJobs } from "./seed-dev-jobs.ts";

const APP = resolve(import.meta.dirname, "..");
const CLI = resolve(APP, "../../packages/@alepha/lore/src/bin/index.ts");
const MAIL = join(APP, "node_modules/.alepha/emails");

const url = (process.argv[2] ?? "http://localhost:3303").replace(/\/$/, "");
const email = readEnv("ADMIN_EMAIL") ?? "admin@alepha.dev";
const password = "Lore-dev-1234";
const slug = "acme";

// A standalone node script: it runs outside any container and imports
// nothing from alepha, so it has no AlephaError and no DateTimeProvider.
function fail(message: string): never {
  // alepha-allow no-bare-error: a standalone script, see above
  throw new Error(message);
}

function now(): number {
  // alepha-allow no-date-now: a standalone script, see above
  return Date.now();
}

// --- HTTP, with a cookie jar ------------------------------------------------

const jar = new Map<string, string>();

async function http(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const res = await fetch(`${url}${path}`, {
    method,
    redirect: "manual",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const at = pair.indexOf("=");
    jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
  }
  return res;
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) fail(`${what}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** The newest mail to `to` written after `since` whose subject matches. */
async function mailCode(
  to: string,
  since: number,
  subject: RegExp,
): Promise<string> {
  const prefix = to.replace(/[^a-zA-Z0-9@.-]/g, "_");
  for (let i = 0; i < 50; i++) {
    if (existsSync(MAIL)) {
      const files = readdirSync(MAIL)
        .filter((f) => f.startsWith(prefix) && f.endsWith(".eml.json"))
        .map((f) => join(MAIL, f))
        .filter((f) => statSync(f).mtimeMs >= since - 1_000)
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
      for (const file of files) {
        try {
          const mail = JSON.parse(readFileSync(file, "utf-8"));
          if (!subject.test(mail.subject ?? "")) continue;
          const code =
            /letter-spacing:\s*8px[^>]*>\s*([A-Z0-9]{6})\s*</i.exec(
              mail.body,
            ) ?? /<span[^>]*>\s*([A-Z0-9]{6})\s*<\/span>/i.exec(mail.body);
          if (code) return code[1];
        } catch {
          // Still being written.
        }
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  fail(`no mail to ${to} matching ${subject} in ${MAIL}`);
}

/** Signs in, clearing the new-device code step. False: no such account. */
async function signIn(): Promise<boolean> {
  const since = now();
  const res = await http("POST", "/_auth/token?provider=credentials", {
    username: email,
    password,
  });
  if (res.ok) return true;
  const body = (await res.json().catch(() => ({}))) as {
    data?: { challenge?: string; deviceTrust?: boolean };
  };
  if (res.status !== 401 || !body.data?.deviceTrust || !body.data.challenge) {
    return false;
  }
  const code = await mailCode(email, since, /sign-in code/i);
  await json(
    await http("POST", "/_auth/mfa", { challenge: body.data.challenge, code }),
    "new device",
  );
  return true;
}

async function register(): Promise<void> {
  const since = now();
  const intent = await json<{
    intentId: string;
    expectCaptcha?: boolean;
    expectEmailVerification?: boolean;
  }>(
    await http("POST", "/api/users/register", {
      email,
      password,
      firstName: "Ada",
      lastName: "Admin",
      // The `.env.example` Turnstile secret passes any token.
      captchaToken: "dev",
    }),
    "register",
  );
  // The first account of an empty realm is not asked for a code.
  const verify = intent.expectEmailVerification;
  await json(
    await http("POST", "/api/users/register/complete", {
      intentId: intent.intentId,
      emailCode: verify ? await mailCode(email, since, /./) : undefined,
      captchaToken: "dev",
    }),
    "register complete",
  );
}

/** The signed-in visitor's action paths, from the page's `apiLinks`. */
async function actions(): Promise<Record<string, { path: string }>> {
  const html = await (await http("GET", "/")).text();
  const m = /<script[^>]*id="__ssr_private"[^>]*>([\s\S]*?)<\/script>/.exec(
    html,
  );
  const links = m
    ? JSON.parse(m[1])["alepha.server.request.apiLinks"]
    : undefined;
  if (!links?.actions) fail("no apiLinks in the page");
  const prefix = links.prefix ?? "/api";
  return Object.fromEntries(
    Object.entries(links.actions as Record<string, { path: string }>).map(
      ([k, v]) => [k, { path: `${prefix}${v.path}` }],
    ),
  );
}

// --- The lore CLI -----------------------------------------------------------

let key = "";

/** Runs one `lore` command as the seeded key, and returns the number it made. */
function lore(...args: string[]): number {
  const res = spawnSync("node", [CLI, ...args, "--output", "json"], {
    encoding: "utf-8",
    env: {
      ...process.env,
      NODE_ENV: "development",
      LORE_URL: url,
      LORE_API_KEY: key,
      LORE_PROJECT: slug,
      CLAUDECODE: "",
      NO_COLOR: "1",
    },
  });
  if (res.status !== 0) {
    fail(`lore ${args.join(" ")}: ${res.stderr}${res.stdout}`);
  }
  const made = res.stdout.trim() ? JSON.parse(res.stdout) : {};
  return made.shortId ?? made.number;
}

// --- Seed -------------------------------------------------------------------

if (!(await signIn())) {
  await register();
  if (!(await signIn())) fail(`cannot sign in as ${email}`);
  console.log(`registered ${email}`);
} else {
  console.log(`signed in as ${email}`);
}

let api = await actions();
const existing = await http(
  "GET",
  api.getProjectBySlug.path.replace(":slug", slug),
);

let projectId = 0;
if (existing.ok) {
  console.log(`project ${slug} already exists, left as it is`);
} else {
  ({ id: projectId } = await json<{ id: number }>(
    await http("POST", api.createProject.path, {
      title: "Acme",
      capabilities: [
        { key: "plan" },
        { key: "remember" },
        { key: "chat" },
        { key: "prompts" },
      ],
    }),
    "create project",
  ));
  console.log("created project acme");
}

api = await actions();
({ token: key } = await json<{ token: string }>(
  await http("POST", api.createApiKey.path, {
    name: `dev seed ${new Date().toISOString()}`,
  }),
  "create api key",
));

if (!existing.ok) {
  const epic = lore(
    "epic",
    "create",
    "--title",
    "Checkout v2",
    "--description",
    "One page instead of three, saved cards, and an order that cannot be placed twice.",
  );

  const quests: Array<{
    title: string;
    area: string;
    priority: string;
    epic?: boolean;
    state?: "doing" | "done";
  }> = [
    {
      title: "Single-page checkout form",
      area: "storefront",
      priority: "high",
      epic: true,
      state: "doing",
    },
    {
      title: "Reuse saved cards at checkout",
      area: "payments",
      priority: "high",
      epic: true,
    },
    {
      title: "Idempotency key on order creation",
      area: "api",
      priority: "high",
      epic: true,
      state: "done",
    },
    { title: "Search forgives one typo", area: "api", priority: "medium" },
    {
      title: "Offline cart on the mobile app",
      area: "mobile",
      priority: "low",
    },
    {
      title: "Shipping notification email",
      area: "api",
      priority: "medium",
      state: "done",
    },
  ];
  const numbers = quests.map((q) =>
    lore(
      "quest",
      "create",
      "--title",
      q.title,
      "--area",
      q.area,
      "--priority",
      q.priority,
      ...(q.epic ? ["--epic", String(epic)] : []),
    ),
  );
  // Ready only once its quests are filed: an epic's plan freezes at the
  // first accepted quest.
  lore("epic", "set", "status", String(epic), "--status", "ready");
  quests.forEach((q, i) => {
    if (!q.state) return;
    lore("quest", "accept", String(numbers[i]));
    if (q.state === "done") {
      lore(
        "quest",
        "complete",
        String(numbers[i]),
        "--message",
        "Shipped, with its tests.",
      );
    }
  });

  const dir = lore("directory", "create", "Architecture");
  lore(
    "folio",
    "create",
    "--title",
    "Payment flow",
    "--summary",
    "How an order becomes a charge.",
    "--content",
    "The storefront posts the cart with an idempotency key; the API creates the order, then asks the payment provider for a charge.",
    "--directory",
    String(dir),
    "--pinned",
  );
  console.log(`seeded epic, ${quests.length} quests and a folio`);

  const jobs = await seedJobs({ url, projectId, http, lore, quests: numbers });
  console.log(`seeded ${jobs} finished agent jobs`);
}

console.log(`
url       ${url}/${slug}
sign in   ${email} / ${password}
api key   ${key}`);

function readEnv(name: string): string | undefined {
  const file = join(APP, ".env");
  if (process.env[name]) return process.env[name];
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, "utf-8")
    .split("\n")
    .find((l) => l.startsWith(`${name}=`));
  return (
    line
      ?.slice(name.length + 1)
      .replace(/^"|"$/g, "")
      .trim() || undefined
  );
}
