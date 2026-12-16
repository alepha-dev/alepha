import { defineConfig } from "alepha/cli/config";
import { i18n } from "alepha/cli/i18n";
import { bay, cloudflare, infra } from "alepha/cli/infra";

import { RehearseMigrationCommand } from "./scripts/rehearsal/RehearseMigrationCommand.ts";

export default defineConfig({
  // ⚠️ Top-level `image:`, not `build.docker`. Config follows the command that
  // reads it, and Docker left `alepha build --target=docker` for `alepha
  // image`. `build.cloudflare` stays under `build`, because `wrangler.jsonc`
  // really is written by the build.
  image: {
    // The framework's own default since #Q3882. Spelled out all the same:
    // `.nvmrc` is v26 and the release workflow runs 26.x, and a default that
    // moved on would ship the container on a Node major nothing in CI
    // exercises, with `node:sqlite` still moving between majors.
    from: "node:26-alpine",
    tag: "ghcr.io/alepha-dev/lore",
    oci: true,
    // The evidence a buyer's security review asks for (#E134): an SBOM
    // attestation, read from `build.sbom`'s `dist/sbom.cdx.json` which the
    // image also carries, and a `mode=max` provenance. Both live in the image
    // index, so the image is built with `--push` (`image:release`): Verify
    // Lore and Release push it to a registry on the runner first.
    //
    // ⚠️ `mode=max` records build arguments: nothing secret goes in `args`.
    //
    // Both architectures, one index (#Q3858). arm64 was dropped in folio
    // #F1338 because a hand-written buildx step in `release.yml` was the only
    // multi-arch build; it came back as this option, the build `alepha image`
    // runs everywhere. The cheapest VPS plans are ARM, and so is a Mac.
    //
    // ⚠️ The Dockerfile's `RUN` line runs under emulation for the platform
    // that is not the runner's: the workflows install the QEMU binfmt
    // handlers before `image:release`, and a local multi-arch build needs
    // them too (Docker Desktop has them).
    platforms: ["linux/amd64", "linux/arm64"],
    sbom: true,
    provenance: true,
    // All four are config because none can be derived: `package.json` is
    // `private: true` with no description and no license, and `source` must
    // never come from the git remote (a fork would publish the wrong URL,
    // permanently, on a public artifact).
    labels: {
      source: "https://github.com/alepha-dev/alepha",
      title: "Lore",
      description: "Project management and telemetry for Alepha applications.",
      licenses: "MIT",
    },
    volumes: ["/data"],
    env: {
      DATA_DIR: "/data",
      // The driver strips the `sqlite://` prefix, so this resolves to
      // `/data/lore.db`, and `NodeSqliteProvider.onStart` migrates it on
      // boot. That is what removes the operator step.
      DATABASE_URL: "sqlite:///data/lore.db",
      // Generated and persisted on first boot. A baked constant would be
      // one token-forgery key shared by every install of a public image.
      APP_SECRET_FILE: "/data/.app_secret",
      SERVER_PORT: "3000",
    },
    // ⚠️ No REGISTRATION_ALLOWED, on purpose. The image ships OPEN, like
    // the deployed instance: `bootstrapFirstUser` makes the first account
    // the administrator, and they close registration from admin in one
    // click. Shipping closed was reversed because its failure mode is
    // unrecoverable - see the comment in `AppSecurityProvider`.
  },
  // Dev ports live in the 33xx band, which `playwright.port.ts` keeps strictly
  // DISJOINT from the 4300-4999 e2e band. The two used to be the same number,
  // and a running `yarn dev` was then adopted by the e2e suite. Every app
  // without a `dev.port` binds 5173.
  dev: { port: 3303 },
  // The self-hosted image. `docker run -p 3000:3000 -v lore:/data <image>`
  // and nothing else: everything an operator would otherwise have to pass is
  // baked in `image:` above, and everything optional stays off until its env
  // var appears.
  //
  // ⚠️ It no longer costs the ordinary build anything, and no longer needs a
  // target to stay out of its way. Docker left `alepha build` entirely:
  // `yarn build` produces `dist/` and `alepha image` turns it into an image,
  // so the Cloudflare deploy and the self-hosted image read the same output
  // instead of one of them steering the build.
  build: {
    // ⚠️ Both slices, from one build. Lore ships to two places: a Cloudflare
    // Worker (lore.alepha.app) and a self-hosted image (ghcr.io). They differ
    // only in the server link, so the client bundle, the prerender and the
    // asset compression are done once and the artifact carries both.
    //
    // One universal archive (#Q5007). Order decides the primary, and node is
    // first on purpose: it is what `dist/package.json` points at, what
    // `alepha image` packages, and what a self-hosted deployer spawns. The
    // Worker takes its slice by name, and a Bay deploy that asks for `bun`
    // names that slice to Bay.
    runtime: ["node", "workerd", "bun"],
    // `dist/sbom.cdx.json`, for the image's SBOM attestation (#E134). At the
    // root of `dist/`, outside `public/`: neither the Worker's assets nor the
    // Node server's static files serve it, and `lore artifacts push` archives
    // it like any other file.
    sbom: true,
    cloudflare: {
      config: {
        /**
         * 30 seconds of CPU per invocation, the Workers Paid default, set
         * here so that nobody raises it again without reading this (#Q4762).
         *
         * It is ONE limit for the whole Worker: every `fetch` and the queue
         * consumer that runs Lore's `$job`s alike (deploys included, through
         * `AlephaApiJobsQueue`, registered by `LoreCoreApi`). Cloudflare's CPU
         * table has one configurable row and nothing grants a queue consumer
         * more; the consumer's 15 minutes are wall time, not CPU.
         *
         * It was 300,000 (5 minutes) for big-site deploys (#1205), before
         * #E137 made the unpack and hashing native. Since then the heaviest
         * invocations are alepha.dev deploys at 4 to 10 s of CPU, and an
         * ordinary request uses milliseconds. What the 5 minutes bought in
         * December 2026 was a `GET /` that kept rendering after its
         * response for 58.6 s of CPU and killed its isolate with
         * `exceededMemory`, taking every other request on it along: at 30 s
         * a runaway dies alone, with Error 1102, before the memory limit.
         *
         * A deploy that one day needs more is the signal to split its work,
         * not to raise this: read the max CPU of `queue` and `fetch`
         * invocations (GraphQL `workersInvocationsAdaptive`, `max(cpuTime)`
         * by `eventType`) before touching it.
         */
        limits: { cpu_ms: 30_000 },
        /**
         * Smart Placement: Cloudflare runs the Worker near what it talks to,
         * here the D1 primary in WEUR, instead of in the colo that took the
         * request (#Q2403).
         *
         * A page makes 10 to 20 sequential D1 queries, and each is a round
         * trip to the primary. Measured before this line, 2026-09-15 to
         * 2026-09-18: `POST /sigils/ingest` took a median 84 ms at CDG and
         * 480 to 760 ms from IAD, DFW, SJC, LAX and SIN, with CPU at 9 to
         * 60 ms everywhere, and about half of all requests arrive through US
         * colos. Ingest is writes, which a read replica cannot serve, so this
         * is the only lever for that path.
         *
         * It pulls against D1 read replicas, which move reads toward the
         * user: with both on, Cloudflare places by measured latency and one
         * can cancel the other's gain. The plan was one at a time with a
         * measurement in between; a Saturday gave too little non-European
         * traffic to read, and the owner chose to turn both on (2026-09-19),
         * so their effects are no longer separable. It needs traffic before
         * it takes effect: read the Worker's placement status (Workers API,
         * `placement_status`, `SUCCESS` since 2026-09-19).
         *
         * ⚠️ It works, and it helps nobody who matters.
         *
         * The honest measurement is the dashboard's Placement Performance
         * table (Workers, lore-production, Metrics), NOT a before-and-after
         * on the logs: it compares placed requests against the share
         * Cloudflare keeps unplaced, at the same moment, while a time window
         * conflates every other thing that moved in it. Read 2026-09-20 over
         * 24 hours, p90 unplaced against placed: Dulles 1603 ms to 399,
         * Los Angeles 2230 to 1235, Seattle 1891 to 1688, Chicago 1746 to
         * 1857. Chicago is the break-even bet losing, which is what a low
         * query count from a colo with no better backbone path looks like.
         *
         * Every row there is a US request location, which is to say a
         * crawler or a monitor hitting the sigil-instrumented apps. Lore's
         * human traffic is a handful of people in France arriving through
         * CDG, where the primary already is, so their requests are placed
         * local and never enter that table at all. So this line and the
         * replicas below keep their config because they cost nothing and
         * measurably help the bots, not because a page load anyone waits on
         * got faster.
         */
        placement: { mode: "smart" },
        /**
         * D1 read replicas (#Q2403): reads go through the Sessions API so a
         * replica near the request can serve them, and the bookmark rides in
         * the `alepha_d1_bookmark` cookie so a user reads their own writes.
         * Needs the database's own switch as well, `read_replication.mode:
         * "auto"` on `lore-production`, turned on 2026-09-19; either half
         * alone changes nothing.
         *
         * Replicas DO serve reads, and the D1 dashboard's Total queries
         * chart is where that is visible (broken down by the region that
         * served each query; nothing in Lore logs `served_by_region` per
         * query). Read 2026-09-20 over 24 hours: WEUR 12.35k, ENAM 1.24k,
         * WNAM 596, APAC 9, EEUR 2, against 11,455 reads and 3,627 writes
         * for the same window from `d1AnalyticsAdaptiveGroups`. A write can
         * only ever be served by the primary, so the 1,847 queries outside
         * WEUR are reads, and they are 16% of all reads.
         *
         * That split IS the tension between the two features, quantified. A
         * read leaves WEUR only when the Worker issuing it ran outside WEUR,
         * which today means the share Smart Placement leaves unplaced plus
         * the locations it decides not to move. Placement takes the other
         * 84% by pulling the work to the data, where the nearest replica is
         * the primary. Neither number says a human was served: every one of
         * those reads belongs to crawler and monitor traffic.
         *
         * ⚠️ A `var`, not an entry in the deploy job's `env:`. The deploy
         * pushes only the keys in the build manifest's env list, and that
         * list is the graph as instantiated under Node, where
         * `CloudflareD1Provider`, the one that declares this key, is never
         * built. Set there, it would be dropped from every push while the
         * deploy reported success: the `CLOUDFLARE_ANALYTICS_TOKEN` outage of
         * 2026-08-11 by the same route. A var is uploaded as a plain-text
         * binding whatever the manifest says, and it is not a secret.
         */
        vars: {
          DATABASE_D1_MODE: "sessions",
          // What `$robots` compares a request's host to, so a `workers.dev`
          // address answers `Disallow: /`. A self-hosted image has none, and
          // answers for its own host.
          PUBLIC_URL: "https://lore.alepha.app",
          // Where Lore reports its own telemetry and builds its feedback
          // link: itself. The reporting package has no default sink
          // (#Q4778), and the deploy job's `env:` gives only SIGIL_KEY.
          SIGIL_SINK: "https://lore.alepha.app",
        },
      },
    },
  },
  plugins: [
    infra({
      // ⚠️ Pinned, and never a `project`: the Worker is `lore-production`, and
      // any other name provisions an empty D1 and moves lore.alepha.app onto
      // it. The package name says the same today; this keeps a rename of the
      // package from renaming production.
      name: "lore",
      // Worker secrets are auto-detected from the build manifest's `env`
      // list (every `$env`-declared key), so no `secrets.keys` is needed —
      // CI delivers them via the deploy job's `env:` and the deploy step
      // resolves each from `process.env`. Set `secrets.keys` only to override.
      environments: {
        // Lore moved to lore.alepha.app (#Q3755). The old host stays attached
        // while clients move: a zone rule on alepha.dev redirects its pages,
        // and its websockets, API and MCP calls are still served here.
        production: cloudflare({
          domain: "lore.alepha.app",
          aliases: ["lore.alepha.dev"],
        }),
        // lore-next.alepha.app, the breakable sandbox of the Bay rewrite
        // (#Q4983, folio #F1597): the `web` service of the Bay stack
        // `lore/next` on a VPS, beside its Postgres and Redis, on Bun. Deploy
        // goes to it while `main` must not reach production, until the
        // cutover (#Q4956). Its secrets live in the stack environment, so the
        // deploy job passes none.
        next: bay({
          host: "ubuntu@51.255.160.17",
          stack: "lore",
          runtime: "bun",
        }),
      },
    }),
    i18n({
      // `@alepha/ui` lives at ../../../framework/packages/@alepha/ui. The i18n
      // scanner needs to see both app source and the shared UI block strings
      // to extract a complete catalog.
      //
      // And every `@lore` package (#E75): they carry no `check:i18n` of their
      // own (a workspace with no dictionary exits 2), so this run scans them,
      // one at a time because the scanner takes no glob. A package missing
      // here has its `tr()` calls unseen, and its keys reported as unused.
      scan: [
        "src",
        "../../packages/@lore/core/src",
        "../../packages/@lore/plan/src",
        "../../packages/@lore/remember/src",
        "../../packages/@lore/ship/src",
        "../../packages/@lore/plan-requirements/src",
        "../../packages/@lore/chat/src",
        "../../packages/@lore/prompts/src",
        "../../../framework/packages/@alepha/ui/src",
      ],
      dynamicPrefixes: [
        // The Machines list's presets, by status (#Q5275).
        "machines.preset.",
        // A quest usage entry's source, cost kind and split (#Q5138), by value.
        "usage.source.",
        "usage.costKind.",
        "usage.split.",
        // Admin > Users reads each realm role's description by name (#Q4775).
        "admin.role.",
        // A quest's agent assignee (#Q4353): its CLI's name, by adapter.
        "quest.agent.cli.",
        // Account kinds, providers, capabilities and statuses, and the add
        // dialog's labels and hints (#Q4666, #Q4961), by value.
        "accounts.kind.",
        "accounts.provider.",
        "accounts.capability.",
        "accounts.status.",
        "accounts.addDialog.secret.",
        "accounts.addDialog.hint.",
        // A GitLab token's scope (#Q4972), by value.
        "accounts.gitlab.tokenScope.",
        // A reference's hover card names its kind (#Q4349).
        "folios.wikilink.kind.",
        // Settings > Prompts (#Q4280): an arg's type, a check's source and
        // the editor's title, by value.
        "prompts.arg.",
        "prompts.check.",
        "prompts.editor.",
        // A pinnable page's label and a spotlight row (#Q4284), by key.
        "prompts.page.",
        // The trigger form's choices, schedules and weekdays (#Q4581).
        "prompts.trigger.schedule.",
        "prompts.trigger.when.",
        "prompts.weekday.",
        "prompts.spotlight.",
        "notifications.channels.kind.",
        "notifications.event.",
        "notifications.resource.",
        "notifications.capability.",
        "notifications.channel.",
        "notifications.form.filter.",
        "thresholds.",
        // A table folio's column types (#E144), named after the type.
        "folios.table.type.",
        // The quest preset bar: each button's label and hint, by preset key.
        "quest.presets.",
        // The epics rail (#Q3780): `epic.presets.<key>` and its `.hint`.
        "epic.presets.",
        // The assistant's tool steps (#Q3211), named after the tool.
        "assistant.tool.",
        // The assistant's confirmation cards (#Q3210), titled by tool.
        "assistant.confirm.",
        // A machine's console (#Q5091): its Metrics range and chart titles,
        // and its Ingress modes, by value.
        "machine.stats.range.",
        "machine.chart.title.",
        "machine.ingress.mode.",
        // The Reports bar (#Q2996): its period and grain, built from the value.
        "reports.filter.range.",
        "reports.filter.grain.",
        "reports.summary.line.",
        "reports.flow.bucket.",
        "reports.flow.band.",
        "reports.flow.size.",
        "reports.backlog.age.",
        "reports.team.channel.",
        "reports.team.day.",
        "reports.team.column.",
        "reports.team.sort.",
        "uptime.checksOver.",
        "uptime.kind.",
        "uptime.status.",
        "uptime.window.",
        // The dashboard tiles of #E77: tr(`dashboard.empty.${reason}`) over
        // the closed `dashboardEmptyReasonSchema` set, tr(`dashboard.badge.${code}`)
        // and tr(`dashboard.marker.${kind}`) over codes a resolver puts on a
        // row or a marker, tr(`dashboard.segment.${label}`) over the named
        // progress segments. All four are values on the wire, never literals.
        "dashboard.empty.",
        "dashboard.badge.",
        // A card's subtitle, by the key its value names (#Q4425).
        "dashboard.subtitle.",
        "dashboard.marker.",
        "dashboard.segment.",
        // tr(`dashboard.source.${key}`): a "needs you" source's "N more".
        "dashboard.source.",
        // tr(`account.notifications.category.${category}`) and its
        // `.description`. A category is a string a `$notification` template
        // registers, so the set is the DECLARATIONS: a plugin can add one
        // this app has no key for, and the page falls back to the raw
        // category name rather than rendering a blank row.
        "account.notifications.category.",
        // tr(`feedback.filter.${status}`) - pending/accepted/rejected.
        "feedback.filter.",
        // tr(`feedback.empty.detail.${status}.title` / `.body`) - the detail
        // pane's per-filter empty state. Constructed, never written out.
        "feedback.empty.detail.",
        // tr(`insights.range.${r}`) — 1d/7d/30d.
        "insights.range.",
        // tr(`insights.traffic.${t}`) — all/humans/bots, the Analytics tab's
        // population filter. `.note` under the same prefix is written out in
        // full, so it is exempted here without being hidden by it.
        "insights.traffic.",
        // tr(`insights.vitals.${key}`) — lcp/cls/inp/fcp/ttfb (Web Vitals p75 cards).
        "insights.vitals.",
        // tr(`insights.device.${d.device}`) — mobile/tablet/desktop.
        "insights.device.",
        // tr(`auth.invitation.${status}`): the six ways an invite link can
        // fail to open the register form (accountExists / invalid / expired /
        // accepted / declined / revoked). `auth.invitation.signIn` is written
        // out in full and so is not hidden by this prefix.
        "auth.invitation.",
        // tr(`activity.resource.${type}`) - the Activity table's resource
        // labels, one per `$audit` type declared in `LoreAudits`. Constructed
        // rather than written out because the set is the DECLARATIONS: a new
        // audit type reaches the page the moment it exists, and the call site
        // falls back to the raw value until somebody writes the label.
        "activity.resource.",
        // tr(`errors.origin.${origin}`) — client/server crash provenance badge.
        "errors.origin.",
        // tr(`errors.thread.event.${kind}`): one line of an error's timeline
        // per kind of triage event (#E185).
        "errors.thread.event.",
        "errors.thread.job.",
        // tr(`language.${code}`) — @alepha/ui button-language picker labels.
        "language.",
        // tr(`quest.create.estimate.unit.${unit}`) and its `.one` singular —
        // minutes/hours/days, chosen in the custom estimate popover.
        "quest.create.estimate.unit.",
        // The dashboard's Add-card panel is GENERATED from the metric
        // registry, so every one of these is constructed: the group heading
        // from `descriptor.group`, and the filter field and its options from
        // the metric's own Zod schema. Adding a metric adds keys under these
        // prefixes and touches no component.
        "dashboard.group.",
        "dashboard.filterField.",
        "dashboard.filterValue.",
        // The rank matrix is GENERATED from the `$permission` catalogue, so
        // every column heading and every group heading is constructed:
        // `tr(permission.label)` off the registry entry. Declaring a
        // permission adds keys under this prefix and touches no component.
        "permission.",
        // tr(`parameters.${path}`) - the admin Parameters tree labels every
        // node by its dotted `$parameter` path, so the set is the
        // DECLARATIONS: a new parameter is labelled by its title-cased last
        // segment until somebody writes an entry here.
        "parameters.",
        // A landing batch's status and each source's outcome, by value, on a
        // landing job's page (#Q5103).
        "jobs.landingBatch.status.",
        "jobs.landingBatch.outcome.",
      ],
    }),
    // `alepha rehearse`: the pending migrations applied to a throwaway copy
    // of lore-production, row counts compared (#Q2603). Run only on an
    // ephemeral CI runner with interruption cleanup, never from a laptop.
    RehearseMigrationCommand,
  ],
});
