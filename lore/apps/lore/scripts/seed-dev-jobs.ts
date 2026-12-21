/**
 * Finished agent jobs for the dev seed (`seed-dev.ts`), so the Agents page
 * has job sessions to show without a real Agent host.
 *
 * A fake machine is enrolled in the project and plays Bay over its real
 * link (`/ws/machines`), as the e2e suite's `playMachine` does: it says
 * hello, reports an inventory with Claude Code signed in, and answers each
 * `job-run` Lore sends it with a scripted Claude Code `stream-json` log,
 * then the job's outcome and its terminal ack. Lore's own pipeline turns the
 * log into the session's trace, so the page shows what a real run would.
 *
 * The log's events are sent one frame at a time, a little apart: a step's
 * duration is the time between its call and its result reaching Lore.
 */
import WebSocket from "ws";

export interface SeedJobsContext {
  url: string;
  projectId: number;
  /** The signed-in visitor's HTTP, with the seed's cookie jar. */
  http: (method: string, path: string, body?: unknown) => Promise<Response>;
  /** Runs one `lore` command as the seeded key. */
  lore: (...args: string[]) => unknown;
  /** The quest numbers the seed filed, in its order. */
  quests: number[];
}

// --- A scripted Claude Code log ---------------------------------------------

type Event = Record<string, unknown>;

/** One event of the log, and how long after the previous one it arrives. */
interface Timed {
  event: Event;
  delayMs: number;
}

interface ToolOptions {
  /** How long the call runs before its result arrives. */
  ms?: number;
  /** The result is an error: a command that exited non-zero, a refusal. */
  error?: boolean;
}

/**
 * A Claude Code run, written as the calls it makes: each call is its
 * `assistant` tool_use followed by the `user` tool_result Claude Code
 * writes, the way `--output-format stream-json` prints them.
 */
class Transcript {
  public readonly events: Timed[] = [];
  protected calls = 0;

  protected readonly model: string;

  constructor(
    model = "claude-opus-5-5",
    cwd = "/home/bay-jobs/workspaces/acme/src",
  ) {
    this.model = model;
    this.push(
      { type: "system", subtype: "init", model, cwd, session_id: "seed" },
      0,
    );
  }

  /** Text the agent writes between its calls. */
  public say(text: string, delayMs = 300): this {
    return this.push(
      {
        type: "assistant",
        message: { model: this.model, content: [{ type: "text", text }] },
      },
      delayMs,
    );
  }

  public bash(
    command: string,
    output: string,
    options: ToolOptions & { description?: string } = {},
  ): this {
    return this.tool(
      "Bash",
      {
        command,
        ...(options.description ? { description: options.description } : {}),
      },
      options.error ? `Exit code 1\n${output}` : output,
      options,
    );
  }

  /** A Lore MCP call; its result is the JSON the tool answered. */
  public lore(
    tool: string,
    input: Record<string, unknown>,
    result: unknown,
    options: ToolOptions = {},
  ): this {
    return this.tool(
      `mcp__lore__${tool}`,
      input,
      [{ type: "text", text: JSON.stringify(result) }],
      options,
    );
  }

  public tool(
    name: string,
    input: Record<string, unknown>,
    content: unknown,
    options: ToolOptions = {},
  ): this {
    this.calls += 1;
    const id = `toolu_seed_${String(this.calls).padStart(3, "0")}`;
    this.push(
      {
        type: "assistant",
        message: {
          model: this.model,
          content: [{ type: "tool_use", id, name, input }],
        },
      },
      120,
    );
    return this.push(
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content,
              ...(options.error ? { is_error: true } : {}),
            },
          ],
        },
      },
      options.ms ?? 200,
    );
  }

  /** The run's last line: its final reply and what it cost. */
  public result(text: string, totals: Totals, isError = false): this {
    return this.push(
      {
        type: "result",
        subtype: isError ? "error_during_execution" : "success",
        is_error: isError,
        result: text,
        num_turns: totals.turns,
        total_cost_usd: totals.costUsd,
        usage: {
          input_tokens: totals.inputTokens - totals.cacheReadTokens,
          cache_read_input_tokens: totals.cacheReadTokens,
          cache_creation_input_tokens: 0,
          output_tokens: totals.outputTokens,
        },
        modelUsage: { [this.model]: { contextWindow: 200_000 } },
      },
      300,
    );
  }

  protected push(event: Event, delayMs: number): this {
    this.events.push({ event, delayMs });
    return this;
  }
}

interface Totals {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

/** A job the fake machine plays: the prompt it answers, and how it ends. */
interface ScriptedJob {
  prompt: string;
  title: string;
  description: string;
  text: string;
  transcript: Transcript;
  outcome: {
    status: "done" | "failed";
    exitCode: number;
    result: string;
    reason?: string;
    totals: Totals;
  };
}

// --- The jobs ---------------------------------------------------------------

function landing(quests: number[]): ScriptedJob {
  const [form, cards, idempotency] = quests;
  const result = [
    `**Result:** #Q${idempotency} landed. \`main\` was fast-forwarded to \`0918bfe8a8\`, and Verify passed on that commit (all four gates green).`,
    "",
    `**Verify:** the first run failed in one place: the end-to-end test \`checkout.spec.ts:131\` ("a saved card fills the form") failed all 3 attempts. I treated it as a flaky test, for three reasons:`,
    "",
    `- #Q${idempotency} changes only the order API's idempotency check.`,
    "- It touches no storefront code.",
    "- The same test passed in `main`'s own Verify.",
    "",
    `I reran the failed job, and the second run passed. I filed the flaky test as #Q${form + 10} with a suggested fix.`,
    "",
    "**Landed:**",
    "",
    `- #Q${idempotency}, from \`q/${idempotency}\``,
    "",
    `**Dropped:** #Q${cards}, from \`q/${cards}\`: its commit conflicts with \`main\` in \`payments/cards.ts\` beyond a plain resolution.`,
    "",
    `**Branches deleted:** \`q/${idempotency}\` and \`lore/land\`. **Branches kept:** \`q/${cards}\`.`,
  ].join("\n");

  const t = new Transcript()
    .say(
      `Two sources in the batch: \`q/${idempotency}\` and \`q/${cards}\`. Resetting \`lore/land\` to \`main\` first.`,
    )
    .bash(
      "git status --short | head; git cherry-pick --abort 2>/dev/null; git fetch origin && git reset --hard origin/main && git clean -fd",
      "HEAD is now at 6e0b285 ci: trigger Verify on lore/land push",
      { ms: 1800, description: "Reset lore/land to origin/main" },
    )
    .lore(
      "quest_get",
      { project: "acme", shortId: idempotency },
      {
        shortId: idempotency,
        title: "Idempotency key on order creation",
        status: "done",
        commits: ["abde77791d"],
      },
    )
    .bash(
      `git fetch origin q/${idempotency} && git cherry-pick abde77791d && git show --stat HEAD | tail -8`,
      [
        `[lore/land d5e4f58] feat(api): idempotency key on order creation (#Q${idempotency})`,
        " api/orders/createOrder.ts        | 42 ++++++++++++++++++++++------",
        " api/orders/createOrder.spec.ts   | 61 +++++++++++++++++++++++++++++++",
        " 2 files changed, 91 insertions(+), 12 deletions(-)",
      ].join("\n"),
      { ms: 1500 },
    )
    .bash(
      `git fetch origin q/${cards} && git cherry-pick 41c0aa2e19`,
      [
        "Auto-merging payments/cards.ts",
        "CONFLICT (content): Merge conflict in payments/cards.ts",
        "error: could not apply 41c0aa2e19... feat(payments): reuse saved cards",
      ].join("\n"),
      { ms: 1200, error: true },
    )
    .bash(
      "git diff --name-only --diff-filter=U; git diff | head -40",
      [
        "payments/cards.ts",
        "<<<<<<< HEAD",
        "export const listCards = (customerId: string) => vault.list(customerId);",
        "=======",
        "export const listCards = async (customerId: string, opts: ListOptions) => {",
        ">>>>>>> 41c0aa2e19 (feat(payments): reuse saved cards)",
      ].join("\n"),
    )
    .say(
      `The conflict in \`payments/cards.ts\` rewrites the signature both sides changed: not a plain resolution. Dropping #Q${cards} from this batch.`,
    )
    .bash(
      "git cherry-pick --abort && git log --oneline -3",
      [
        `d5e4f58 feat(api): idempotency key on order creation (#Q${idempotency})`,
        "6e0b285 ci: trigger Verify on lore/land push",
        "cdf64ea feat(ui): show branch links",
      ].join("\n"),
    )
    .bash(
      "git push --force-with-lease origin lore/land 2>&1 | tail -3",
      "To github.com:acme/acme.git\n + 1f2e3d4...d5e4f58 lore/land -> lore/land (forced update)",
      { ms: 1400 },
    )
    .bash(
      "sleep 20; gh run list --branch lore/land --limit 3 --json databaseId,headSha,status,workflowName",
      '[{"databaseId":50803823766,"headSha":"d5e4f58ad2","status":"in_progress","workflowName":"Verify"}]',
      { ms: 2100 },
    )
    .bash(
      "timeout 1190 gh run watch 50803823766 --exit-status --interval 30 >/dev/null 2>&1; echo $?",
      "1",
      { ms: 4000 },
    )
    .bash(
      'gh run view 50803823766 --json jobs -q \'.jobs[]|select(.conclusion!="success" and .conclusion!="skipped")|"\\(.databaseId) \\(.name)"\'',
      "156784384859 e2e (4/4)",
    )
    .bash(
      'gh api repos/acme/acme/actions/jobs/156784384859/logs > /tmp/e2e4.log; grep -nE "✘|failed|Error:|flaky|passed" /tmp/e2e4.log | tail -20',
      [
        "2571: ✘ [chromium] checkout.spec.ts:131 a saved card fills the form (retry #1)",
        "2588: ✘ [chromium] checkout.spec.ts:131 a saved card fills the form (retry #2)",
        "2590:   Error: expect(locator).toHaveValue(expected) failed",
        "2604:   1 failed",
        "2605:   412 passed (6.8m)",
      ].join("\n"),
      { ms: 1500 },
    )
    .bash(
      "sed -n 2560,2600p /tmp/e2e4.log | cut -c30-250",
      [
        "Locator: getByLabel('Card number')",
        'Expected: "•••• 4242"',
        'Received: ""',
        "Call log:",
        "  - waiting for getByLabel('Card number')",
        '  - locator resolved to <input value="" name="card"/>',
        '  - unexpected value "" (9 times)',
      ].join("\n"),
    )
    .bash(
      `git show HEAD --stat -- storefront/ | head -3; echo "storefront files: $(git show HEAD --name-only -- storefront/ | wc -l)"`,
      "storefront files: 0",
    )
    .bash(
      "for id in $(gh run list --workflow verify.yml --branch main --limit 5 --json databaseId -q '.[].databaseId'); do gh run view $id --json conclusion -q .conclusion; done",
      "success\nsuccess\nsuccess\nsuccess\nsuccess",
      { ms: 2400 },
    )
    .say(
      "The failing test is in the storefront, which the batch does not touch, and it passes on `main`: a flaky test. Rerunning the failed job.",
    )
    .bash(
      "gh run rerun 50803823766 --failed && sleep 30 && timeout 1100 gh run watch 50803823766 --exit-status --interval 30 >/dev/null 2>&1; echo $?",
      "0",
      { ms: 4500 },
    )
    .bash(
      "git fetch origin main -q && git merge-base --is-ancestor origin/main HEAD && git push origin lore/land:main 2>&1 | tail -2",
      "To github.com:acme/acme.git\n   6e0b285..0918bfe  lore/land -> main",
      { ms: 1600 },
    )
    .lore(
      "quest_list",
      { project: "acme", search: "flaky checkout" },
      {
        items: [],
      },
    )
    .lore(
      "quest_create",
      {
        project: "acme",
        title:
          'Flaky e2e: checkout.spec.ts:131 "a saved card fills the form" misses the card',
        area: "storefront",
        tags: ["flaky", "test"],
      },
      { shortId: form + 10, url: `/acme/quests/${form + 10}` },
    )
    .bash(
      `git push origin --delete q/${idempotency} lore/land 2>&1 | tail -2`,
      `To github.com:acme/acme.git\n - [deleted]         q/${idempotency}\n - [deleted]         lore/land`,
    )
    .say(result, 400);

  const totals = {
    turns: 20,
    inputTokens: 668_240,
    outputTokens: 4_602,
    cacheReadTokens: 612_800,
    costUsd: 0.5,
  };
  t.result(result, totals);

  return {
    prompt: "land-batch",
    title: "Land the ready branches",
    description:
      "Stack the landing branches on lore/land, verify, fast-forward main.",
    text: [
      'Land the landing branches of the Lore project "{{project}}" (Quest Flow, no pull request): stack the branches listed under "The batch" below onto the latest base branch on `lore/land`, verify the stacked batch once, and fast-forward the base branch once green.',
      "",
      "## The branch",
      "",
      "- Work on `lore/land`, cut afresh from the latest base branch (`git fetch origin`, `git cherry-pick --abort` if one is in progress, then `git reset --hard origin/<base>` and `git clean -fd` on `lore/land`), never directly on a source's own branch.",
      "- Keep HEAD on `lore/land` for the whole run: stack with `git cherry-pick`, never `git rebase`, and push the base branch from it (`git push origin lore/land:<base>`).",
      "",
      "## Stacking the batch",
      "",
      "1. Take the sources in the order listed. For each, `git fetch origin <branch>` and cherry-pick onto `lore/land` only the commits of the quests listed for it.",
      "2. Resolve a conflict with the whole batch in view. A quest's commit whose conflict is beyond a plain resolution is dropped, and the rest of its branch is stacked without it.",
      "3. Push `lore/land` with `--force-with-lease`, and verify the stacked batch once.",
      "4. A failure no quest of the batch could cause is a flaky test: rerun it once, and file it as a quest tagged `flaky`.",
      "5. Once green, fast-forward the base branch and delete the landed branches.",
    ].join("\n"),
    transcript: t,
    outcome: { status: "done", exitCode: 0, result, totals },
  };
}

function review(quests: number[]): ScriptedJob {
  const search = quests[3];
  const result = [
    `#Q${search} is close: the typo tolerance works for one substitution, but a transposition ("shoes" typed "sheos") still finds nothing.`,
    "",
    "- `api/search/fuzzy.ts:48` counts a swap of two letters as two edits. Damerau-Levenshtein counts it as one.",
    "- The spec has no case for a transposition.",
    "",
    "I left both points as a comment on the quest, with the two-line fix.",
  ].join("\n");
  const t = new Transcript()
    .lore(
      "quest_get",
      { project: "acme", shortId: search },
      {
        shortId: search,
        title: "Search forgives one typo",
        area: "api",
        status: "doing",
      },
    )
    .tool(
      "Grep",
      { pattern: "levenshtein|editDistance", path: "api/search" },
      "api/search/fuzzy.ts:12:export const editDistance = (a: string, b: string): number => {\napi/search/fuzzy.ts:48:    const cost = a[i - 1] === b[j - 1] ? 0 : 1;",
    )
    .tool(
      "Read",
      { file_path: "/home/bay-jobs/workspaces/acme/src/api/search/fuzzy.ts" },
      [
        "    10\t/** How many single-letter edits turn `a` into `b`. */",
        "    11\texport const editDistance = (a: string, b: string): number => {",
        "    12\t  const d = grid(a.length + 1, b.length + 1);",
        "    48\t    const cost = a[i - 1] === b[j - 1] ? 0 : 1;",
        "    49\t    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);",
      ].join("\n"),
    )
    .tool(
      "Glob",
      { pattern: "api/search/**/*.spec.ts" },
      "api/search/fuzzy.spec.ts\napi/search/searchProducts.spec.ts",
    )
    .bash(
      "yarn vitest run api/search 2>&1 | tail -6",
      [
        " ✓ api/search/fuzzy.spec.ts (6 tests) 4ms",
        " ✓ api/search/searchProducts.spec.ts (9 tests) 31ms",
        "",
        " Test Files  2 passed (2)",
        "      Tests  15 passed (15)",
      ].join("\n"),
      { ms: 2600, description: "Run the search specs" },
    )
    .bash(
      `node -e 'import("./api/search/fuzzy.ts").then(m=>console.log(m.editDistance("shoes","sheos")))'`,
      "2",
      { ms: 900 },
    )
    .say(result)
    .lore(
      "quest_comment_add",
      { project: "acme", shortId: search, body: result },
      { id: "c-1" },
    );
  const totals = {
    turns: 9,
    inputTokens: 141_022,
    outputTokens: 1_874,
    cacheReadTokens: 120_400,
    costUsd: 0.12,
  };
  t.result(result, totals);
  return {
    prompt: "review-quest",
    title: "Review a quest's work",
    description:
      "Read a quest's change and its tests, and comment on what is missing.",
    text: "Review the work done on the quest named below in the project {{project}}: read its change and its tests, try the case it is about, and leave what is missing as a comment on the quest.",
    transcript: t,
    outcome: { status: "done", exitCode: 0, result, totals },
  };
}

function failed(): ScriptedJob {
  const reason = "The agent account's usage limit was reached";
  const t = new Transcript()
    .lore(
      "feedback_list",
      { project: "acme", status: "new" },
      {
        items: [
          { id: 14, title: "The checkout button does nothing on Safari 17" },
          { id: 15, title: "Order emails arrive twice" },
        ],
      },
    )
    .bash(
      'grep -rn "sendOrderEmail" api | head',
      "api/orders/createOrder.ts:88:  await sendOrderEmail(order);\napi/orders/onPaid.ts:21:  await sendOrderEmail(order);",
    )
    .say("Order emails are sent twice: once on creation and once on payment.")
    .result(
      reason,
      {
        turns: 4,
        inputTokens: 38_910,
        outputTokens: 612,
        cacheReadTokens: 30_100,
        costUsd: 0.03,
      },
      true,
    );
  return {
    prompt: "triage-feedback",
    title: "Triage new feedback",
    description:
      "Read new feedback, find its cause, and file a quest for each.",
    text: "Triage the new feedback of the project {{project}}: for each, find its cause in the code and file a quest, or answer it when it needs none.",
    transcript: t,
    outcome: {
      status: "failed",
      exitCode: 1,
      result: reason,
      reason,
      totals: {
        turns: 4,
        inputTokens: 38_910,
        outputTokens: 612,
        cacheReadTokens: 30_100,
        costUsd: 0.03,
      },
    },
  };
}

// --- The fake machine -------------------------------------------------------

async function ok(res: Response, what: string): Promise<any> {
  // alepha-allow no-bare-error: a standalone script, see seed-dev.ts
  if (!res.ok) throw new Error(`${what}: ${res.status} ${await res.text()}`);
  return res.json();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function seedJobs(ctx: SeedJobsContext): Promise<number> {
  const jobs = [landing(ctx.quests), review(ctx.quests), failed()];

  // A machine, enrolled the way Bay does it.
  const minted = await ok(
    await ctx.http("POST", `/api/projects/${ctx.projectId}/machines`, {
      slug: "dev-agent-host",
    }),
    "create machine",
  );
  const { token } = await ok(
    await fetch(`${ctx.url}/api/machines/enrol`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${minted.enrolmentToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        version: "1.4.0",
        platform: "linux",
        arch: "x64",
      }),
    }),
    "enrol machine",
  );

  // No agent account: the jobs sign in with the machine's own login, which
  // its inventory says is there (a dev server's default `APP_SECRET`
  // refuses to seal an account's credential anyway).

  const byPrompt = new Map(jobs.map((j) => [j.prompt, j]));
  let left = jobs.length;
  let allDone!: () => void;
  const finished = new Promise<void>((r) => {
    allDone = r;
  });

  const socket = new WebSocket(
    `${ctx.url.replace(/^http/, "ws")}/ws/machines`,
    {
      headers: { authorization: `Bearer ${token}` },
    },
  );
  const send = (frame: Record<string, unknown>) =>
    socket.send(JSON.stringify(frame));
  const machineApi = (id: string, leaf: string) =>
    `${ctx.url}/api/machines/commands/${id}/${leaf}`;

  const play = async (commandId: string) => {
    send({ type: "ack", id: commandId, status: "running" });
    // The spec is served once the running ack is recorded: it names the
    // prompt this run is for.
    let spec: { prompt?: string; job?: { prompt?: string } } | undefined;
    for (let i = 0; i < 50 && !spec; i++) {
      const res = await fetch(machineApi(commandId, "job"), {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.ok) spec = await res.json();
      else await sleep(100);
    }
    const job = [...byPrompt.values()].find((j) =>
      JSON.stringify(spec ?? {}).includes(j.text.slice(0, 30)),
    );
    if (!job) {
      send({ type: "ack", id: commandId, status: "failed", error: "unknown" });
      return;
    }
    byPrompt.delete(job.prompt);

    let offset = 0;
    for (const { event, delayMs } of job.transcript.events) {
      await sleep(delayMs);
      const data = `${JSON.stringify(event)}\n`;
      send({ type: "log", id: commandId, stream: "stdout", offset, data });
      offset += Buffer.byteLength(data, "utf8");
    }
    await sleep(300);

    const form = new FormData();
    form.append(
      "file",
      new File([JSON.stringify(job.outcome)], "outcome.json", {
        type: "application/json",
      }),
    );
    await ok(
      await fetch(machineApi(commandId, "result"), {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
      }),
      "job outcome",
    );
    send({
      type: "ack",
      id: commandId,
      status: job.outcome.status === "done" ? "done" : "failed",
      ...(job.outcome.status === "done"
        ? {}
        : { error: job.outcome.reason ?? "failed" }),
    });
    if (--left === 0) allDone();
  };

  await new Promise<void>((ready, fail) => {
    const timer = setTimeout(
      // alepha-allow no-bare-error: a dev script stops on it, nothing catches it
      () => fail(new Error("the fake machine never completed its handshake")),
      20_000,
    );
    socket.on("error", fail);
    socket.on("open", () =>
      send({
        type: "hello",
        version: "1.4.0",
        platform: "linux",
        arch: "x64",
        modules: ["runners", "apps", "metrics"],
        configRevision: 0,
      }),
    );
    socket.on("message", (raw) => {
      const frame = JSON.parse((raw as Buffer).toString("utf8")) as {
        type: string;
        id: string;
        kind: string;
      };
      if (frame.type === "command") {
        if (frame.kind === "job-run") {
          void play(frame.id);
        } else {
          send({ type: "ack", id: frame.id, status: "done" });
        }
        return;
      }
      if (frame.type !== "welcome") return;
      send({
        type: "inventory",
        at: new Date().toISOString(),
        data: {
          runners: {
            user: "bay-jobs",
            asSelf: false,
            running: [],
            lanes: { write: 1, read: jobs.length, chat: 2 },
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
        },
      });
      clearTimeout(timer);
      ready();
    });
  });

  // Lore offers a machine to prompts once its inventory says Claude Code.
  for (let i = 0; ; i++) {
    const res = await ctx.http(
      "GET",
      `/api/projects/${ctx.projectId}/prompt-hosts`,
    );
    const hosts = res.ok ? ((await res.json()).hosts as string[]) : [];
    if (hosts.includes("dev-agent-host")) break;
    // alepha-allow no-bare-error: a standalone script, see seed-dev.ts
    if (i > 100) throw new Error("the fake machine never became a prompt host");
    await sleep(200);
  }

  for (const job of jobs) {
    ctx.lore(
      "prompt",
      "create",
      job.prompt,
      "--title",
      job.title,
      "--description",
      job.description,
      "--text",
      job.text,
      "--source",
      "none",
    );
    ctx.lore("prompt", "run", job.prompt);
  }

  const timeout = setTimeout(() => {
    console.error(`still waiting on ${left} seeded job(s)`);
  }, 60_000);
  await finished;
  clearTimeout(timeout);
  // Let Lore write each session's last message before the link drops.
  await sleep(1_500);
  socket.close();
  return jobs.length;
}
